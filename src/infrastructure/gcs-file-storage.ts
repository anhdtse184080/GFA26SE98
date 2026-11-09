import { Storage, type Bucket } from '@google-cloud/storage';
import type { FileStorage } from '../common/ports/file-storage.js';

/** Mã lỗi HTTP GCS trả về khi object không tồn tại. */
const NOT_FOUND = 404;
/** Số lượt tải GCS song song: mở workspace tải hàng chục model 3D cùng lúc. */
const MAX_CONCURRENT_DOWNLOADS = 6;
/** Chỉ cache file sản phẩm (thumbnail, model 3D): khóa có timestamp nên nội dung của một khóa không đổi. */
const CACHEABLE_PREFIX = 'products/';
const MAX_CACHE_BYTES = 256 * 1024 * 1024;
const MAX_CACHED_FILE_BYTES = 64 * 1024 * 1024;

/** Google Cloud Storage, bucket private: không cấp URL công khai, mọi lượt tải đi qua API. */
export class GcsFileStorage implements FileStorage {
  private readonly storage: Storage;
  private readonly bucket: Bucket;
  private activeDownloads = 0;
  private readonly downloadQueue: (() => void)[] = [];
  /** Lượt đọc đang chạy theo khóa: nhiều request cùng một file chỉ tải một lần. */
  private readonly inFlight = new Map<string, Promise<Buffer | null>>();
  /** LRU: `Map` giữ thứ tự chèn, phần tử đầu là phần tử dùng lâu nhất. */
  private readonly cache = new Map<string, Buffer>();
  private cacheBytes = 0;

  /** `credentials`:  (JSON key của service accountđã giải mã từ `GCS_CREDENTIALS_BASE64`). */
  constructor(bucketName: string, credentials: GcsCredentials) {
    this.storage = new Storage({
      projectId: credentials.project_id,
      credentials,
    });
    this.bucket = this.storage.bucket(bucketName);
  }

  async save(key: string, data: Buffer, contentType: string): Promise<void> {
    this.forget(key);
    await this.bucket.file(key).save(data, {
      contentType,
      resumable: false,
      metadata: { cacheControl: 'private, max-age=0' },
    });
  }

  read(key: string): Promise<Buffer | null> {
    const cached = this.cache.get(key);
    if (cached) {
      this.cache.delete(key);
      this.cache.set(key, cached);
      return Promise.resolve(cached);
    }
    const running = this.inFlight.get(key);
    if (running) return running;
    const pending: Promise<Buffer | null> = this.downloadInTurn(key)
      .then((data) => {
        // `save` / `delete` trong lúc tải đã gỡ `inFlight`: nội dung vừa tải không còn đúng để cache
        if (data && this.inFlight.get(key) === pending)
          this.remember(key, data);
        return data;
      })
      .finally(() => {
        if (this.inFlight.get(key) === pending) this.inFlight.delete(key);
      });
    this.inFlight.set(key, pending);
    return pending;
  }

  async delete(key: string): Promise<void> {
    this.forget(key);
    await this.bucket.file(key).delete({ ignoreNotFound: true });
  }

  private async downloadInTurn(key: string): Promise<Buffer | null> {
    if (this.activeDownloads >= MAX_CONCURRENT_DOWNLOADS) {
      // Lượt kết thúc chuyển chỗ thẳng cho lượt chờ, `activeDownloads` giữ nguyên.
      await new Promise<void>((resume) => this.downloadQueue.push(resume));
    } else {
      this.activeDownloads += 1;
    }
    try {
      // Không dùng `File.download()`: đường stream của SDK gắn > 10 listener lên mỗi response (MaxListenersExceededWarning).
      const { data } = await this.storage.authClient.request<ArrayBuffer>({
        url: `${this.storage.apiEndpoint}/storage/v1/b/${encodeURIComponent(this.bucket.name)}/o/${encodeURIComponent(key)}?alt=media`,
        responseType: 'arraybuffer',
        retry: true,
      });
      return Buffer.from(data);
    } catch (error) {
      if (isNotFound(error)) return null;
      throw error;
    } finally {
      const next = this.downloadQueue.shift();
      if (next) next();
      else this.activeDownloads -= 1;
    }
  }

  private remember(key: string, data: Buffer): void {
    if (
      !key.startsWith(CACHEABLE_PREFIX) ||
      data.length > MAX_CACHED_FILE_BYTES
    ) {
      return;
    }
    this.cache.set(key, data);
    this.cacheBytes += data.length;
    for (const [oldKey, old] of this.cache) {
      if (this.cacheBytes <= MAX_CACHE_BYTES) break;
      this.cache.delete(oldKey);
      this.cacheBytes -= old.length;
    }
  }

  private forget(key: string): void {
    this.inFlight.delete(key);
    const cached = this.cache.get(key);
    if (!cached) return;
    this.cache.delete(key);
    this.cacheBytes -= cached.length;
  }
}

export interface GcsCredentials {
  client_email: string;
  private_key: string;
  project_id?: string;
}

/**
 * Giải mã `GCS_CREDENTIALS_BASE64` (JSON key service account mã hóa base64).
 * Sai định dạng → `null` (env validation báo lỗi, không in giá trị bí mật).
 */
export function decodeGcsCredentials(base64: string): GcsCredentials | null {
  try {
    const json: unknown = JSON.parse(
      Buffer.from(base64.trim(), 'base64').toString('utf8'),
    );
    if (typeof json !== 'object' || json === null) return null;
    const { client_email, private_key } = json as Record<string, unknown>;
    if (typeof client_email !== 'string' || typeof private_key !== 'string') {
      return null;
    }
    return json as GcsCredentials;
  } catch {
    return null;
  }
}

function isNotFound(error: unknown): boolean {
  return (error as { code?: unknown } | null)?.code === NOT_FOUND;
}
