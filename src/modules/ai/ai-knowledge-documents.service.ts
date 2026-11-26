import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { Inject, Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import {
  AI_CHAT_MODEL,
  type AiChatModel,
} from '../../common/ports/ai-chat-model.js';
import {
  ROOM_TYPES,
  type RoomType,
} from '../apartments/entities/room.entity.js';
import { CatalogService } from '../catalog/catalog.service.js';
import type { DesignStyle } from '../design-styles/entities/design-style.entity.js';
import type { Product } from '../products/entities/product.entity.js';
import {
  COLOR_FAMILIES,
  type ColorFamily,
  type KnowledgeChunkEnrichment,
  type KnowledgeChunkMetadata,
  MATERIAL_FAMILIES,
  type MaterialFamily,
  SIZE_CLASS_LABELS,
  SIZE_CLASSES,
  type SizeClass,
} from './entities/knowledge-chunk.entity.js';
import {
  PROMPT_TEMPLATE_CODES,
  type PromptTemplate,
} from './entities/prompt-template.entity.js';
import { PromptTemplatesRepository } from './prompt-templates.repository.js';

/** File từ điển ở thư mục gốc dự án (`src/modules/ai` và `dist/modules/ai` đều cách gốc 3 cấp). */
const DICTIONARY_PATH = fileURLToPath(
  new URL('../../../ai-knowledge/attribute-dictionary.md', import.meta.url),
);

/** Mô tả sản phẩm dài thì cắt bớt trước khi embed. */
const MAX_PRODUCT_DESCRIPTION_CHARS = 1000;
/** Mô tả mỗi phong cách đưa vào prompt làm giàu (chỉ để đối chiếu). */
const MAX_STYLE_GUIDE_CHARS_FOR_ENRICHMENT = 800;
/** Gồm cả phần suy luận của model GPT-5.x. */
const ENRICHMENT_MAX_OUTPUT_TOKENS = 1500;
const ENRICHMENT_TIMEOUT_MS = 60_000;
/** Số lời gọi LLM chạy song song khi index nhiều sản phẩm. */
const ENRICHMENT_CONCURRENCY = 4;
/** Nhãn dòng LLM được phép xuất (dòng khác bị bỏ). */
const ENRICHMENT_LABELS = [
  'Đặc điểm',
  'Hợp phong cách vì',
  'Ý định tìm kiếm liên quan',
] as const;
const MAX_ENRICHMENT_LINE_CHARS = 400;

const SIZE_DIMENSIONS = ['WIDTH', 'DEPTH', 'HEIGHT'] as const;
type SizeDimension = (typeof SIZE_DIMENSIONS)[number];

/** Một nguồn cần index: văn bản (dữ liệu thật + nhãn từ điển) + metadata đã tính sẵn. */
export interface SourceDocument {
  sourceId: string;
  styleId: string | null;
  text: string;
  metadata: Omit<
    KnowledgeChunkMetadata,
    'contentHash' | 'embeddingModel' | 'enrichment'
  >;
  /** Chỉ sản phẩm: đầu vào của LLM làm giàu. */
  enrichmentInput?: { productData: string; styleGuides: string };
}

/** Prompt + model dùng cho một lượt index; `key` vào `contentHash` (đổi prompt / model → làm giàu lại). */
export interface EnrichmentPlan {
  template: PromptTemplate;
  key: string;
}

export interface EnrichedText {
  text: string;
  meta: KnowledgeChunkEnrichment;
}

/** Lựa chọn cho tham số lọc của tool trợ lý AI (mã + nhãn tiếng Việt). */
export interface AttributeOptions {
  colors: { code: ColorFamily; label: string }[];
  materials: { code: MaterialFamily; label: string }[];
  rooms: { code: RoomType; label: string }[];
  sizes: { code: SizeClass; label: string }[];
}

interface FamilyEntry<C extends string> {
  code: C;
  label: string;
  synonyms: string[];
}

interface Matcher<C extends string> {
  code: C;
  /** Khớp nguyên từ (cờ `gu`), dùng với `search` / `replace`. */
  pattern: RegExp;
}

interface SizeThreshold {
  dimension: SizeDimension;
  small: number;
  large: number;
}

interface AttributeDictionary {
  colors: FamilyEntry<ColorFamily>[];
  materials: FamilyEntry<MaterialFamily>[];
  colorMatchers: Matcher<ColorFamily>[];
  materialMatchers: Matcher<MaterialFamily>[];
  roomLabels: Map<RoomType, string>;
  categoryRooms: Map<string, RoomType[]>;
  sizeThresholds: Map<string, SizeThreshold>;
}

interface TableRow {
  line: number;
  cells: string[];
}

/**
 * Dựng tài liệu nguồn cho kho tri thức RAG (v21): văn bản dữ liệu thật của phong cách / sản phẩm, nhóm thuộc tính theo
 * từ điển `ai-knowledge/attribute-dictionary.md` (đọc lúc khởi động) và phần ngữ cảnh do LLM viết (prompt
 * `PRODUCT_KNOWLEDGE_ENRICHMENT`). Tách khỏi `AiKnowledgeService` (index / tìm) vì cả hai cùng vượt ~600 dòng.
 * File từ điển sai → log lỗi, không gán thuộc tính (tìm kiếm vẫn chạy).
 */
@Injectable()
export class AiKnowledgeDocumentsService implements OnModuleInit {
  private readonly logger = new Logger(AiKnowledgeDocumentsService.name);
  private dictionary: AttributeDictionary | null = null;
  /** SHA-256 nội dung file từ điển (kèm trạng thái), vào `contentHash`. */
  private dictionaryKey = 'missing';

  constructor(
    private readonly catalog: CatalogService,
    private readonly templates: PromptTemplatesRepository,
    @Inject(AI_CHAT_MODEL) private readonly chatModel: AiChatModel,
  ) {}

  async onModuleInit(): Promise<void> {
    await this.loadDictionary();
  }

  /** Khóa của từ điển hiện tại (đổi nội dung file → đổi khóa → `ai:index` gán lại). */
  get dictionaryVersion(): string {
    return this.dictionaryKey;
  }

  /** `null` khi từ điển chưa nạp được (tool không nhận tham số lọc thuộc tính). */
  attributeOptions(): AttributeOptions | null {
    const dict = this.dictionary;
    if (!dict) return null;
    return {
      colors: dict.colors.map((c) => ({ code: c.code, label: c.label })),
      materials: dict.materials.map((m) => ({ code: m.code, label: m.label })),
      rooms: ROOM_TYPES.map((code) => ({
        code,
        label: dict.roomLabels.get(code) ?? code,
      })),
      sizes: SIZE_CLASSES.map((code) => ({
        code,
        label: SIZE_CLASS_LABELS[code],
      })),
    };
  }

  /** Thương hiệu → khóa so sánh: viết thường, bỏ dấu, gộp khoảng trắng. */
  brandKey(brand: string): string {
    return brand
      .normalize('NFD')
      .replace(/\p{M}/gu, '')
      .replace(/đ/g, 'd')
      .replace(/Đ/g, 'D')
      .toLowerCase()
      .replace(/\s+/g, ' ')
      .trim();
  }

  // ---------- Tài liệu nguồn ----------

  styleDocument(style: DesignStyle): SourceDocument {
    const description = style.description?.trim() ?? '';
    const colorFamilies = this.matchColors(description);
    const materialFamilies = this.matchMaterials(description);
    const text = [
      `Phong cách thiết kế: ${style.name} (mã ${style.code})`,
      description,
      this.labelLine('Nhóm màu', colorFamilies, this.dictionary?.colors),
      this.labelLine(
        'Nhóm chất liệu',
        materialFamilies,
        this.dictionary?.materials,
      ),
    ]
      .filter((l): l is string => Boolean(l))
      .join('\n');
    return {
      sourceId: style.id,
      styleId: style.id,
      text,
      metadata: {
        styleCode: style.code,
        ...(colorFamilies.length ? { colorFamilies } : {}),
        ...(materialFamilies.length ? { materialFamilies } : {}),
      },
    };
  }

  productDocument(product: Product): SourceDocument {
    const styles = (product.styles ?? []).flatMap((ps) =>
      ps.style ? [ps.style] : [],
    );
    const description = product.description
      ?.trim()
      .slice(0, MAX_PRODUCT_DESCRIPTION_CHARS);
    const dict = this.dictionary;

    const colorFamilies = this.productColors(product);
    // Cột chất liệu có giá trị thì chỉ dùng cột đó; trống mới dò trong mô tả (mô tả hay nhắc vật liệu xung quanh).
    const fromMaterial = this.matchMaterials(product.material);
    const materialFamilies = fromMaterial.length
      ? fromMaterial
      : this.matchMaterials(description);
    const roomTypes = product.category
      ? (dict?.categoryRooms.get(product.category.code) ?? [])
      : [];
    const sizeClass = this.sizeClass(product);
    const brandKey = product.brand ? this.brandKey(product.brand) : '';

    // Không đưa số (giá, kích thước, tồn kho) vào chunk: embedding không so được số, số đổi thì phải gọi lại LLM.
    // Kích thước chỉ vào dưới dạng nhãn "Cỡ" (theo ngưỡng của từ điển); giá lọc theo bảng `products` lúc tìm.
    const text = [
      `Sản phẩm: ${product.name}`,
      product.category
        ? `Danh mục: ${product.category.name} (${product.category.code})`
        : null,
      product.brand ? `Thương hiệu: ${product.brand}` : null,
      product.material ? `Chất liệu: ${product.material}` : null,
      product.colorName ? `Màu: ${product.colorName}` : null,
      styles.length
        ? `Phong cách: ${styles.map((s) => s.name).join(', ')}`
        : null,
      description ? `Mô tả: ${description}` : null,
      this.labelLine('Nhóm màu', colorFamilies, dict?.colors),
      this.labelLine('Nhóm chất liệu', materialFamilies, dict?.materials),
      roomTypes.length
        ? `Phòng phù hợp: ${roomTypes.map((r) => dict?.roomLabels.get(r) ?? r).join(', ')}`
        : null,
      sizeClass ? `Cỡ: ${SIZE_CLASS_LABELS[sizeClass]}` : null,
    ]
      .filter((l): l is string => Boolean(l))
      .join('\n');

    return {
      sourceId: product.id,
      styleId: null,
      text,
      metadata: {
        categoryCode: product.category?.code,
        styleCodes: styles.map((s) => s.code),
        ...(colorFamilies.length ? { colorFamilies } : {}),
        ...(materialFamilies.length ? { materialFamilies } : {}),
        ...(roomTypes.length ? { roomTypes: [...roomTypes] } : {}),
        ...(sizeClass ? { sizeClass } : {}),
        ...(brandKey ? { brandKey } : {}),
      },
      enrichmentInput: {
        productData: text,
        styleGuides: styles
          .map(
            (s) =>
              `- ${s.name}: ${(s.description?.trim() || '(chưa có mô tả)').slice(0, MAX_STYLE_GUIDE_CHARS_FOR_ENRICHMENT)}`,
          )
          .join('\n'),
      },
    };
  }

  // ---------- LLM làm giàu ----------

  /** Prompt active + model cho lượt index; `null` = không làm giàu (chưa cấu hình OpenAI / chưa seed prompt). */
  async prepareEnrichment(): Promise<EnrichmentPlan | null> {
    if (!this.chatModel.isConfigured()) return null;
    const template = await this.templates.findActiveByCode(
      PROMPT_TEMPLATE_CODES.PRODUCT_KNOWLEDGE_ENRICHMENT,
    );
    if (!template) {
      this.logger.warn(
        `Chưa có prompt ${PROMPT_TEMPLATE_CODES.PRODUCT_KNOWLEDGE_ENRICHMENT} (chạy npm run seed): chunk sản phẩm không được làm giàu`,
      );
      return null;
    }
    return {
      template,
      key: `${template.id}:${template.version}:${this.chatModel.modelName}`,
    };
  }

  /**
   * Gọi LLM cho các tài liệu có `enrichmentInput` (tối đa `ENRICHMENT_CONCURRENCY` lời gọi song song). Kết quả cùng thứ
   * tự `documents`; `null` = không làm giàu được (lỗi / output rỗng / bị cắt; đã log). Không ném lỗi.
   */
  async enrich(
    documents: readonly SourceDocument[],
    plan: EnrichmentPlan,
  ): Promise<(EnrichedText | null)[]> {
    const results: (EnrichedText | null)[] = documents.map(() => null);
    let next = 0;
    const worker = async () => {
      while (next < documents.length) {
        const i = next++;
        results[i] = await this.enrichOne(documents[i], plan);
      }
    };
    await Promise.all(
      Array.from(
        { length: Math.min(ENRICHMENT_CONCURRENCY, documents.length) },
        worker,
      ),
    );

    const done = results.filter((r): r is EnrichedText => r !== null);
    if (done.length) {
      const input = done.reduce((s, r) => s + r.meta.inputTokens, 0);
      const output = done.reduce((s, r) => s + r.meta.outputTokens, 0);
      this.logger.log(
        `Làm giàu ${done.length}/${documents.length} chunk sản phẩm (${this.chatModel.modelName}, prompt v${plan.template.version}): ${input} token vào, ${output} token ra`,
      );
    }
    return results;
  }

  private async enrichOne(
    doc: SourceDocument,
    plan: EnrichmentPlan,
  ): Promise<EnrichedText | null> {
    if (!doc.enrichmentInput) return null;
    const instructions = plan.template.render({
      productData: doc.enrichmentInput.productData,
      styleGuides:
        doc.enrichmentInput.styleGuides || '(sản phẩm chưa gắn phong cách)',
    });
    let raw = '';
    let inputTokens = 0;
    let outputTokens = 0;
    let incomplete = false;
    try {
      for await (const chunk of this.chatModel.streamTurn({
        instructions,
        input: [
          {
            type: 'message',
            role: 'user',
            content: 'Viết phần làm giàu theo đúng định dạng đầu ra.',
          },
        ],
        tools: [],
        previousTurnId: null,
        maxOutputTokens: ENRICHMENT_MAX_OUTPUT_TOKENS,
        signal: AbortSignal.timeout(ENRICHMENT_TIMEOUT_MS),
      })) {
        if (chunk.type === 'text-delta') raw += chunk.text;
        if (chunk.type === 'done') {
          inputTokens = chunk.inputTokens;
          outputTokens = chunk.outputTokens;
          incomplete = chunk.incomplete;
        }
      }
    } catch (error) {
      this.logger.warn(
        `Không làm giàu được chunk sản phẩm ${doc.sourceId}: ${errorMessage(error)}`,
      );
      return null;
    }
    const text = incomplete ? '' : sanitizeEnrichment(raw);
    if (!text) {
      this.logger.warn(
        `LLM trả phần làm giàu rỗng / sai định dạng / bị cắt cho sản phẩm ${doc.sourceId}`,
      );
      return null;
    }
    return {
      text,
      meta: {
        promptVersion: plan.template.version,
        model: this.chatModel.modelName,
        inputTokens,
        outputTokens,
      },
    };
  }

  // ---------- Gán thuộc tính ----------

  private productColors(product: Product): ColorFamily[] {
    const byName = this.matchColors(product.colorName);
    if (byName.length || !this.dictionary) return byName;
    const byHex = product.colorCode ? hexColorFamily(product.colorCode) : null;
    return byHex ? [byHex] : [];
  }

  private matchColors(text: string | null | undefined): ColorFamily[] {
    return this.dictionary
      ? matchFamilies(text, this.dictionary.colorMatchers, COLOR_FAMILIES)
      : [];
  }

  private matchMaterials(text: string | null | undefined): MaterialFamily[] {
    return this.dictionary
      ? matchFamilies(text, this.dictionary.materialMatchers, MATERIAL_FAMILIES)
      : [];
  }

  private sizeClass(product: Product): SizeClass | null {
    const threshold = product.category
      ? this.dictionary?.sizeThresholds.get(product.category.code)
      : undefined;
    if (!threshold) return null;
    const value =
      threshold.dimension === 'WIDTH'
        ? product.widthMm
        : threshold.dimension === 'DEPTH'
          ? product.depthMm
          : product.heightMm;
    if (value === null) return null;
    if (value < threshold.small) return 'SMALL';
    if (value > threshold.large) return 'LARGE';
    return 'MEDIUM';
  }

  private labelLine<C extends string>(
    title: string,
    codes: readonly C[],
    entries: readonly FamilyEntry<C>[] | undefined,
  ): string | null {
    if (!codes.length || !entries) return null;
    const labels = codes.map(
      (code) => entries.find((e) => e.code === code)?.label ?? code,
    );
    return `${title}: ${labels.join(', ')}`;
  }

  // ---------- Đọc từ điển ----------

  private async loadDictionary(): Promise<void> {
    let content: string;
    try {
      content = await readFile(DICTIONARY_PATH, 'utf8');
    } catch (error) {
      this.logger.error(
        `Không đọc được từ điển thuộc tính ${DICTIONARY_PATH}: ${errorMessage(error)}. Không gán thuộc tính khi index.`,
      );
      return;
    }
    const hash = createHash('sha256').update(content).digest('hex');
    const { dictionary, errors } = parseDictionary(content);
    if (!dictionary) {
      this.dictionaryKey = `invalid:${hash}`;
      for (const error of errors) {
        this.logger.error(`attribute-dictionary.md: ${error}`);
      }
      this.logger.error(
        'Từ điển thuộc tính sai định dạng: không gán thuộc tính khi index (sửa file, khởi động lại, chạy npm run ai:index)',
      );
      return;
    }
    this.dictionary = dictionary;
    this.dictionaryKey = hash;
    await this.warnUnknownCategories(dictionary);
  }

  /** Mã danh mục trong từ điển không có trong catalog đang hoạt động → chỉ cảnh báo (danh mục có thể bị tắt). */
  private async warnUnknownCategories(
    dict: AttributeDictionary,
  ): Promise<void> {
    try {
      const active = new Set(
        (await this.catalog.listActiveCategories()).map((c) => c.code),
      );
      const unknown = [
        ...new Set([
          ...dict.categoryRooms.keys(),
          ...dict.sizeThresholds.keys(),
        ]),
      ].filter((code) => !active.has(code));
      if (unknown.length) {
        this.logger.warn(
          `attribute-dictionary.md: danh mục không có / đang tắt trong catalog: ${unknown.join(', ')}`,
        );
      }
    } catch (error) {
      this.logger.warn(
        `Không kiểm được mã danh mục của từ điển: ${errorMessage(error)}`,
      );
    }
  }
}

// ---------- Hàm thuần ----------

function normalizeText(text: string): string {
  return text.normalize('NFC').toLowerCase();
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Khớp từ đồng nghĩa dài trước, xóa đoạn đã khớp để "trắng kem" không khớp thêm "kem". Kết quả theo thứ tự enum. */
function matchFamilies<C extends string>(
  text: string | null | undefined,
  matchers: readonly Matcher<C>[],
  order: readonly C[],
): C[] {
  if (!text) return [];
  let rest = normalizeText(text);
  const found = new Set<C>();
  for (const m of matchers) {
    if (rest.search(m.pattern) !== -1) {
      found.add(m.code);
      rest = rest.replace(m.pattern, ' ');
    }
  }
  return order.filter((c) => found.has(c));
}

/** `#RRGGBB` → nhóm màu theo HSL (gần đúng; tên màu khớp từ điển được ưu tiên hơn). */
function hexColorFamily(hex: string): ColorFamily | null {
  const m = /^#([0-9a-f]{6})$/i.exec(hex);
  if (!m) return null;
  const n = Number.parseInt(m[1], 16);
  const r = ((n >> 16) & 255) / 255;
  const g = ((n >> 8) & 255) / 255;
  const b = (n & 255) / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  const d = max - min;
  const s = d === 0 ? 0 : d / (1 - Math.abs(2 * l - 1));
  let h = 0;
  if (d !== 0) {
    if (max === r) h = ((g - b) / d) % 6;
    else if (max === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    h = (h * 60 + 360) % 360;
  }
  if (l >= 0.92) return 'WHITE';
  if (l <= 0.12) return 'BLACK';
  if (s < 0.12) return l > 0.8 ? 'WHITE' : l < 0.22 ? 'BLACK' : 'GRAY';
  if (h >= 20 && h < 65 && l > 0.7 && s < 0.7) return 'BEIGE';
  if (h >= 10 && h < 50 && l < 0.45) return 'BROWN';
  if (h < 15 || h >= 345) return l > 0.7 ? 'PINK' : 'RED';
  if (h < 40) return 'ORANGE';
  if (h < 70) return 'YELLOW';
  if (h < 170) return 'GREEN';
  if (h < 255) return 'BLUE';
  if (h < 290) return 'PURPLE';
  return 'PINK';
}

/** Giữ các dòng có nhãn cho phép (bỏ gạch đầu dòng / Markdown), mỗi nhãn tối đa 1 dòng. Không còn dòng nào → ''. */
function sanitizeEnrichment(raw: string): string {
  const kept = new Map<string, string>();
  for (const line of raw.split(/\r?\n/)) {
    const cleaned = line
      .replace(/\*\*/g, '')
      .replace(/^\s*(?:[-*•]|\d+[.)])\s*/, '')
      .trim();
    const sep = cleaned.indexOf(':');
    if (sep <= 0) continue;
    const label = ENRICHMENT_LABELS.find(
      (l) => normalizeText(l) === normalizeText(cleaned.slice(0, sep).trim()),
    );
    const value = cleaned.slice(sep + 1).trim();
    if (!label || !value || kept.has(label)) continue;
    kept.set(label, `${label}: ${value.slice(0, MAX_ENRICHMENT_LINE_CHARS)}`);
  }
  return ENRICHMENT_LABELS.flatMap((l) => kept.get(l) ?? []).join('\n');
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

// ---------- Parse file từ điển ----------

const SECTION_COLUMNS = {
  COLOR_FAMILIES: 3,
  MATERIAL_FAMILIES: 3,
  ROOM_TYPES: 2,
  CATEGORY_ROOM_TYPES: 2,
  SIZE_THRESHOLDS: 4,
} as const;
type SectionName = keyof typeof SECTION_COLUMNS;

/** Bảng Markdown theo mục `## TÊN`: bỏ dòng tiêu đề cột (dòng bảng đầu tiên) và dòng `|---|`. */
function readSections(content: string): Map<string, TableRow[]> {
  const sections = new Map<string, TableRow[]>();
  let current: TableRow[] | null = null;
  let headerSkipped = false;
  content.split(/\r?\n/).forEach((raw, index) => {
    const line = raw.trim();
    const heading = /^##\s+(\S+)\s*$/.exec(line);
    if (heading) {
      current = [];
      headerSkipped = false;
      sections.set(heading[1], current);
      return;
    }
    if (!current || !line.startsWith('|')) return;
    const cells = line
      .replace(/^\|/, '')
      .replace(/\|$/, '')
      .split('|')
      .map((c) => c.trim());
    if (cells.every((c) => /^:?-{3,}:?$/.test(c))) return;
    if (!headerSkipped) {
      headerSkipped = true;
      return;
    }
    current.push({ line: index + 1, cells });
  });
  return sections;
}

function splitList(cell: string): string[] {
  return cell
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

function parseFamilies<C extends string>(
  rows: readonly TableRow[],
  allowed: readonly C[],
  section: string,
  errors: string[],
): FamilyEntry<C>[] {
  const entries: FamilyEntry<C>[] = [];
  const owner = new Map<string, C>();
  for (const { line, cells } of rows) {
    const [code, label, synonymsCell] = cells;
    if (!allowed.includes(code as C)) {
      errors.push(
        `dòng ${line} (${section}): mã "${code}" không có trong code`,
      );
      continue;
    }
    if (entries.some((e) => e.code === code)) {
      errors.push(`dòng ${line} (${section}): mã "${code}" bị lặp`);
      continue;
    }
    if (!label) errors.push(`dòng ${line} (${section}): thiếu nhãn`);
    const synonyms = [
      ...new Set(splitList(synonymsCell).map((s) => normalizeText(s))),
    ];
    for (const s of synonyms) {
      const other = owner.get(s);
      if (other && other !== code) {
        errors.push(
          `dòng ${line} (${section}): từ "${s}" đã thuộc nhóm ${other}`,
        );
      }
      owner.set(s, code as C);
    }
    entries.push({ code: code as C, label, synonyms });
  }
  return entries;
}

function buildMatchers<C extends string>(
  entries: readonly FamilyEntry<C>[],
): Matcher<C>[] {
  return entries
    .flatMap((e) => e.synonyms.map((s) => ({ code: e.code, synonym: s })))
    .sort((a, b) => b.synonym.length - a.synonym.length)
    .map(({ code, synonym }) => ({
      code,
      pattern: new RegExp(
        `(?<![\\p{L}\\p{M}\\p{N}])${escapeRegExp(synonym)}(?![\\p{L}\\p{M}\\p{N}])`,
        'gu',
      ),
    }));
}

function parseRoomList(
  cell: string,
  line: number,
  errors: string[],
): RoomType[] {
  const rooms: RoomType[] = [];
  for (const code of splitList(cell)) {
    if (ROOM_TYPES.includes(code as RoomType)) rooms.push(code as RoomType);
    else
      errors.push(
        `dòng ${line} (CATEGORY_ROOM_TYPES): phòng "${code}" không hợp lệ`,
      );
  }
  return rooms;
}

function parseDictionary(content: string): {
  dictionary: AttributeDictionary | null;
  errors: string[];
} {
  const errors: string[] = [];
  const sections = readSections(content);
  const rowsOf = (name: SectionName): TableRow[] => {
    const rows = sections.get(name);
    if (!rows) {
      errors.push(`thiếu mục "## ${name}"`);
      return [];
    }
    return rows.filter(({ line, cells }) => {
      if (cells.length === SECTION_COLUMNS[name]) return true;
      errors.push(
        `dòng ${line} (${name}): cần ${SECTION_COLUMNS[name]} cột, có ${cells.length}`,
      );
      return false;
    });
  };

  const colors = parseFamilies(
    rowsOf('COLOR_FAMILIES'),
    COLOR_FAMILIES,
    'COLOR_FAMILIES',
    errors,
  );
  const materials = parseFamilies(
    rowsOf('MATERIAL_FAMILIES'),
    MATERIAL_FAMILIES,
    'MATERIAL_FAMILIES',
    errors,
  );

  const roomLabels = new Map<RoomType, string>();
  for (const { line, cells } of rowsOf('ROOM_TYPES')) {
    const [code, label] = cells;
    if (!ROOM_TYPES.includes(code as RoomType)) {
      errors.push(`dòng ${line} (ROOM_TYPES): mã "${code}" không hợp lệ`);
    } else if (!label) {
      errors.push(`dòng ${line} (ROOM_TYPES): thiếu nhãn`);
    } else {
      roomLabels.set(code as RoomType, label);
    }
  }

  const categoryRooms = new Map<string, RoomType[]>();
  for (const { line, cells } of rowsOf('CATEGORY_ROOM_TYPES')) {
    const [category, roomsCell] = cells;
    if (!/^[A-Z][A-Z0-9_]*$/.test(category)) {
      errors.push(
        `dòng ${line} (CATEGORY_ROOM_TYPES): mã danh mục "${category}" không hợp lệ`,
      );
    } else if (categoryRooms.has(category)) {
      errors.push(
        `dòng ${line} (CATEGORY_ROOM_TYPES): danh mục "${category}" bị lặp`,
      );
    } else {
      categoryRooms.set(category, parseRoomList(roomsCell, line, errors));
    }
  }

  const sizeThresholds = new Map<string, SizeThreshold>();
  for (const { line, cells } of rowsOf('SIZE_THRESHOLDS')) {
    const [category, dimension, smallCell, largeCell] = cells;
    const small = Number(smallCell);
    const large = Number(largeCell);
    if (!/^[A-Z][A-Z0-9_]*$/.test(category)) {
      errors.push(
        `dòng ${line} (SIZE_THRESHOLDS): mã danh mục "${category}" không hợp lệ`,
      );
    } else if (sizeThresholds.has(category)) {
      errors.push(
        `dòng ${line} (SIZE_THRESHOLDS): danh mục "${category}" bị lặp`,
      );
    } else if (!SIZE_DIMENSIONS.includes(dimension as SizeDimension)) {
      errors.push(
        `dòng ${line} (SIZE_THRESHOLDS): kích thước "${dimension}" phải là WIDTH | DEPTH | HEIGHT`,
      );
    } else if (
      !Number.isInteger(small) ||
      !Number.isInteger(large) ||
      small <= 0 ||
      large <= small
    ) {
      errors.push(
        `dòng ${line} (SIZE_THRESHOLDS): ngưỡng phải là số nguyên dương, "Nhỏ dưới" < "Lớn trên"`,
      );
    } else {
      sizeThresholds.set(category, {
        dimension: dimension as SizeDimension,
        small,
        large,
      });
    }
  }

  if (errors.length) return { dictionary: null, errors };
  return {
    dictionary: {
      colors,
      materials,
      colorMatchers: buildMatchers(colors),
      materialMatchers: buildMatchers(materials),
      roomLabels,
      categoryRooms,
      sizeThresholds,
    },
    errors,
  };
}
