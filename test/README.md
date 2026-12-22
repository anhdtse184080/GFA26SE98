# Test backend (Vitest)

## Chạy

| Lệnh | Việc |
|---|---|
| `npm run test` | Unit test (`test/**/*.spec.ts`, không có DB, không gọi mạng) |
| `npm run test:cov` | Unit test + coverage (`coverage/`, chỉ tính `src/modules/**/*.service.ts` và `src/common/**`) |
| `npx vitest run test/unit/users` | Chạy một module / một file |
| `docker compose -f docker-compose.test.yml up -d` | Bật DB e2e (ParadeDB `0.27.1-pg17` = PostgreSQL 17 + pgvector + pg_search, cổng **5433**, dữ liệu tmpfs) |
| `npm run test:e2e` | E2E (`test/e2e/**/*.e2e-spec.ts`) trên app Nest thật + DB test |
| `npm run test:e2e:retry` | E2E từng file; file nào bị văng tiến trình (Windows, mã 0xC0000409, "Worker exited unexpectedly") thì chạy lại, tối đa 5 lần. Test fail thật báo lỗi ngay |
| `docker compose -f docker-compose.test.yml down` | Tắt DB e2e |

E2E: global setup chạy migration (đọc thẳng từ `src/database/postgres/migrations`, không cần build). Mỗi file e2e gọi `createE2eApp()`: truncate mọi bảng, seed tối thiểu (5 role, mỗi role 1 tài khoản ACTIVE, phong cách, danh mục), dựng `AppModule` với các port ngoài thay bằng fake. Các file chạy tuần tự. Đổi host / cổng DB bằng `E2E_POSTGRES_HOST`, `E2E_POSTGRES_PORT`.

## Thư mục

```
test/
├── helpers/
│   ├── fakes.ts        # FakeClock, FakeMailer, InMemoryFileStorage, FakePasswordHasher, FakePaymentGateway (PayOS),
│   │                   # FakeAiChatModel, FakeTextEmbedder, FakeContractPdfRenderer, FakeQuotationPdfRenderer, FakeImagePreviewRenderer
│   ├── mocks.ts        # mockOf(Class) (vi.fn cho mọi method), fakeUnitOfWork(), fakeConfig(), caught()
│   ├── factories.ts    # makeUser(role), makeProject(status), makeContract(status), makeMilestone, makeDesignVersion, makeProduct, makeQuotation…
│   ├── index.ts        # export chung cho unit test
│   ├── setup-unit.ts   # tắt log Nest trong unit test (VITEST_NEST_LOG=1 để bật)
│   └── e2e/            # env, DB (migration, seed, truncate), createE2eApp(), login theo role
├── unit/<module>/*.spec.ts
├── e2e/<module>/*.e2e-spec.ts
├── fixtures/e2e/*.dxf           # mặt bằng DXF mẫu cho e2e
└── report/                      # test-summary.md (unit), integration-summary.md (e2e)
```

Không đặt test trong `src/`. Dự án là ESM: import tương đối phải có đuôi `.js`.

## Đặt tên

- Unit test theo module: `UT-<MÃ>-nn - <mô tả>` (vd `UT-USER-07 - createAccount: STAFF hợp lệ → ...`). Mã: AUTH, USER, STYLE, APT, PROJ, SURVEY, AI, DESIGN, MSG, CONTRACT, CAT, PROD, PAY, QUOTE, SCHED.
- Unit test theo sheet Excel (`Report5_Unit_Test-backend.xlsx`): file `test/unit/<module>/<sheet>.spec.ts`, mỗi cột UTCID một test `"<SHEET> UTCIDnn - <mô tả>"`.
- E2E: `IT-FEnn-nn - <mô tả>`.

## Unit test: cách viết

Dựng service bằng `new` (không cần Nest DI), truyền repository mock và fake:

```ts
import { UsersRepository } from '../../../src/modules/users/users.repository.js';
import { UsersService } from '../../../src/modules/users/users.service.js';
import { caught, FakeClock, FakeMailer, fakeConfig, fakeUnitOfWork, makeUser, mockOf } from '../../helpers/index.js';

const users = mockOf(UsersRepository);            // mọi method là vi.fn()
users.save.mockImplementation((u) => Promise.resolve(u));
const service = new UsersService(users, mockOf(OtpService), fakeUnitOfWork(), new FakeClock(), new FakeMailer(), fakeConfig());

const error = await caught(service.activate(makeUser('CUSTOMER')));   // ACTIVE rồi
expect(error.code).toBe('INVALID_USER_STATUS_TRANSITION');
```

- Kiểm tra cả **dữ liệu được lưu** (`expect(repo.save).toHaveBeenCalledWith(expect.objectContaining({...}))`), không chỉ giá trị trả về.
- Lỗi domain: kiểm tra lớp (`NotFoundError`, `ForbiddenError`, `ConflictError`, `BusinessRuleError`…) và `code`.
- Tiền là chuỗi `NUMERIC(15,2)` (`'30000000.00'`); tính bằng `decimal.js`, so sánh dạng chuỗi.
- Thời gian luôn qua `FakeClock` (`clock.set(...)`, `clock.advanceMinutes(n)`), không dùng `Date.now()` trong test.
- `fakeUnitOfWork()` chạy callback trực tiếp; `uow.runs` đếm số transaction, `uow.active` cho biết đang trong transaction.
- `fakeConfig({ PAYMENT_DUE_DAYS: 3 })` thay `ConfigService`.
- Method private: `(service as any).privateMethod(...)` hoặc `Object.create(Service.prototype)` (dựng service không qua constructor khi method không cần dependency).

### Fake hay dùng

| Fake | Dùng |
|---|---|
| `FakeMailer` | `sent[]`, `sentTo(email)`, `lastOtpFor(email)`, `failNext()` |
| `InMemoryFileStorage` | `files` (Map), `has(key)`, `failNextSave()` |
| `FakePaymentGateway` | `configured`, `failing`, `links[]`, `markPaid(orderCode)`, `buildWebhook({ orderCode, amount }, valid)` tạo webhook chữ ký đúng / sai |
| `FakeAiChatModel` | `mode = 'fixed' \| 'error' \| 'slow'`, `reply`, `toolCalls`, `turns[]` |
| `FakeTextEmbedder` | `mode`, `calls[]` |
| `FakeClock` | `set`, `advance`, `advanceMinutes`, `advanceDays` |
| `FakePasswordHasher` | hash = `hashed:<plain>` |

## E2E: cách viết

```ts
import { createE2eApp, type E2eContext } from '../../helpers/e2e/app.js';

let ctx: E2eContext;
beforeAll(async () => { ctx = await createE2eApp(); });
afterAll(() => ctx.close());

it('IT-FE01-05 - GET /users/me → 200', async () => {
  const token = await ctx.login('STAFF');
  await ctx.http().get('/users/me').set('Authorization', `Bearer ${token}`).expect(200);
  const rows = await ctx.db.query('SELECT ...');           // kiểm tra dữ liệu thật trong DB
  expect(ctx.fakes.mailer.sent).toHaveLength(0);           // email đi qua FakeMailer
});
```

Port được thay trong e2e: Mailer, FileStorage, PaymentGateway, AI chat model, embedder, Clock, PasswordHasher, PDF renderer, ảnh preview. Tài khoản seed: `seedCredentials()` trong `helpers/e2e/database.ts`.
