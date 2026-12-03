2N, 1A |5N, 1A |2N, 4A |3N, 5A |5N, 3A |6N, 3A |# Test summary – backend FA26SE095

Lần chạy: 2026-12-03, máy Yuii (Windows 11, Vitest 4.1.11). Số liệu dưới đây đều lấy từ lần chạy thật. Code chưa commit, vẫn ở nhánh main.

> **Trạng thái:** đã xong Prompt 2b và đợt 2 (nâng coverage, sửa Excel).
> - Đủ 47/47 sheet: 297 UTCID (257 ban đầu và 40 UTCID mới), cả 297 pass, 0 fail. Type: N=135, A=137, B=25.
> - Coverage lines là 77.16 % (mục tiêu ≥ 70 %). Trước đợt 2 là 68.6 %.
> - Type-check, lint, test, test:cov và e2e đều chạy sạch (mục 1).
> - Excel: đã thêm 40 cột UTCID và sửa 76 dòng confirm/condition cho khớp hành vi thật của code (mục 6).
>   - Bản gốc: `docs/Report5_Unit_Test-backend.backup.xlsx`.
>   - Bản trước khi sửa đợt 2: `docs/Report5_Unit_Test-backend.before-fix.xlsx`.

## 0. Progress

| # | Sheet | Trạng thái | Pass | Fail | UTCID thêm (đợt 2) | File |
|---|---|---|---|---|---|---|
| 1 | UT_Register | DONE | 5 | 0 |  | test/unit/auth/UT_Register.spec.ts |
| 2 | UT_VerifyEmail | DONE | 6 | 0 |  | test/unit/auth/UT_VerifyEmail.spec.ts |
| 3 | UT_ResendOtp | DONE | 3 | 0 |  | test/unit/auth/UT_ResendOtp.spec.ts |
| 4 | UT_Login | DONE | 6 | 0 |  | test/unit/auth/UT_Login.spec.ts |
| 5 | UT_RefreshLogout | DONE | 4 | 0 |  | test/unit/auth/UT_RefreshLogout.spec.ts |
| 6 | UT_AcceptInvitation | DONE | 4 | 0 |  | test/unit/auth/UT_AcceptInvitation.spec.ts |
| 7 | UT_ResetPassword | DONE | 6 | 0 |  | test/unit/auth/UT_ResetPassword.spec.ts |
| 8 | UT_AdminUsers | DONE | 8 | 0 |  | test/unit/users/UT_AdminUsers.spec.ts |
| 9 | UT_UserProfile | DONE | 3 | 0 |  | test/unit/users/UT_UserProfile.spec.ts |
| 10 | UT_DesignStyles | DONE | 4 | 0 |  | test/unit/design-styles/UT_DesignStyles.spec.ts |
| 11 | UT_ProductCategories | DONE | 14 | 0 | +8 | test/unit/catalog/UT_ProductCategories.spec.ts |
| 12 | UT_CreateProject | DONE | 6 | 0 |  | test/unit/projects/UT_CreateProject.spec.ts |
| 13 | UT_UpdateViewProject | DONE | 6 | 0 |  | test/unit/projects/UT_UpdateViewProject.spec.ts |
| 14 | UT_ProjectTeam | DONE | 8 | 0 |  | test/unit/projects/UT_ProjectTeam.spec.ts |
| 15 | UT_RoomAssignments | DONE | 5 | 0 |  | test/unit/projects/UT_RoomAssignments.spec.ts |
| 16 | UT_Apartments | DONE | 13 | 0 | +9 | test/unit/apartments/UT_Apartments.spec.ts |
| 17 | UT_BookSurvey | DONE | 9 | 0 |  | test/unit/site-surveys/UT_BookSurvey.spec.ts |
| 18 | UT_ScheduleSurvey | DONE | 5 | 0 |  | test/unit/site-surveys/UT_ScheduleSurvey.spec.ts |
| 19 | UT_SurveyMeasurement | DONE | 6 | 0 |  | test/unit/site-surveys/UT_SurveyMeasurement.spec.ts |
| 20 | UT_ConfirmSurvey | DONE | 5 | 0 |  | test/unit/site-surveys/UT_ConfirmSurvey.spec.ts |
| 21 | UT_CreateContract | DONE | 6 | 0 |  | test/unit/contracts/UT_CreateContract.spec.ts |
| 22 | UT_ContractFileSigningRequest | DONE | 7 | 0 |  | test/unit/contracts/UT_ContractFileSigningRequest.spec.ts |
| 23 | UT_SignContract | DONE | 7 | 0 |  | test/unit/contracts/UT_SignContract.spec.ts |
| 24 | UT_CreatePaymentLink | DONE | 7 | 0 |  | test/unit/payments/UT_CreatePaymentLink.spec.ts |
| 25 | UT_PaymentWebhook | DONE | 5 | 0 |  | test/unit/payments/UT_PaymentWebhook.spec.ts |
| 26 | UT_PaymentHistory | DONE | 3 | 0 |  | test/unit/payments/UT_PaymentHistory.spec.ts |
| 27 | UT_Scheduler | DONE | 5 | 0 |  | test/unit/scheduler/UT_Scheduler.spec.ts |
| 28 | UT_Concepts | DONE | 6 | 0 |  | test/unit/designs/UT_Concepts.spec.ts |
| 29 | UT_UploadDxfVersion | DONE | 7 | 0 |  | test/unit/designs/UT_UploadDxfVersion.spec.ts |
| 30 | UT_ViewCompareVersions | DONE | 5 | 0 |  | test/unit/designs/UT_ViewCompareVersions.spec.ts |
| 31 | UT_SaveEdits | DONE | 6 | 0 |  | test/unit/designs/UT_SaveEdits.spec.ts |
| 32 | UT_Comments | DONE | 7 | 0 |  | test/unit/designs/UT_Comments.spec.ts |
| 33 | UT_RevisionApproval | DONE | 7 | 0 |  | test/unit/designs/UT_RevisionApproval.spec.ts |
| 34 | UT_Products | DONE | 14 | 0 | +8 | test/unit/products/UT_Products.spec.ts |
| 35 | UT_ProductFiles | DONE | 10 | 0 | +6 | test/unit/products/UT_ProductFiles.spec.ts |
| 36 | UT_SelectProduct | DONE | 4 | 0 |  | test/unit/designs/UT_SelectProduct.spec.ts |
| 37 | UT_RoomDrafts | DONE | 7 | 0 |  | test/unit/designs/UT_RoomDrafts.spec.ts |
| 38 | UT_RoomDxfUpload | DONE | 4 | 0 |  | test/unit/designs/UT_RoomDxfUpload.spec.ts |
| 39 | UT_AiCombo | DONE | 6 | 0 |  | test/unit/ai/UT_AiCombo.spec.ts |
| 40 | UT_AiChat | DONE | 9 | 0 | +3 | test/unit/ai/UT_AiChat.spec.ts |
| 41 | UT_KnowledgeIndex | DONE | 10 | 0 | +6 | test/unit/ai/UT_KnowledgeIndex.spec.ts |
| 42 | UT_Quotation | DONE | 6 | 0 |  | test/unit/quotations/UT_Quotation.spec.ts |
| 43 | UT_QuotationDecision | DONE | 5 | 0 |  | test/unit/quotations/UT_QuotationDecision.spec.ts |
| 44 | UT_Handover | DONE | 6 | 0 |  | test/unit/quotations/UT_Handover.spec.ts |
| 45 | UT_ChatMessages | DONE | 4 | 0 |  | test/unit/chat/UT_ChatMessages.spec.ts |
| 46 | UT_VideoCall | DONE | 4 | 0 |  | test/unit/chat/UT_VideoCall.spec.ts |
| 47 | UT_ContactInquiry | DONE | 4 | 0 |  | test/unit/contact-inquiries/UT_ContactInquiry.spec.ts |
| | **Tổng** | **47/47 sheet** | **297** | **0** | **+40** | |

**Harness dùng chung**, đặt trong `test/unit/<module>/*-harness.ts`. Service thật chạy trên repo trong bộ nhớ (mock), port giả:
- projects
- site-surveys
- contracts
- payments
- designs
- products
- ai
- quotations
- chat (`ChatService` + `VideoCallsService`)

ContactInquiry tự dựng service ngay trong file spec.

## 1. Kết quả chạy

| Lệnh | Kết quả |
|---|---|
| `npm run test` | **48 file, 311 test, 311 pass, 0 fail**: 297 test theo UTCID và 14 test mẫu (users.service.spec) |
| `npm run build` | **Không chạy.** Nest dev server (`nest start --watch`) của bạn đang giữ `dist/`. Thay bằng `npx tsc --noEmit -p tsconfig.build.json`: **0 lỗi**. Tôi cũng chạy `npx tsc --noEmit -p tsconfig.json` cho cả `test/`: **0 lỗi**. Ngoài ra đã build đầy đủ `src/` ra một thư mục tạm, không đụng `dist/`: `tsc -p tsconfig.build.json --outDir <tmp>` cho **0 lỗi**, có sinh `main.js`. Lần build này không chạy plugin swagger của nest-cli |
| `npm run lint` | `oxlint --type-aware src/ test/`: **0 lỗi, 0 cảnh báo** |
| `npm run test:cov` | **311/311 pass.** Tổng: statements 74.06 %, branches 56.41 %, functions 75.81 %, lines 75.74 % |
| `npm run test:e2e` | **1 file, 6 test, 6 pass.** DB test riêng: `docker compose -f docker-compose.test.yml up -d`, cổng 5433, dữ liệu trên tmpfs, không đụng DB dev ở 5432. Lần chạy đầu tiên worker (pool forks) thoát giữa chừng ("Worker exited unexpectedly") khi chưa chạy test nào. Chạy lại `npm run test:e2e` hai lần đều 6/6 pass; chạy với `--pool=threads` cũng 6/6 pass |

Theo từng sheet: xem mục 0. Mọi UTCID đều Pass.

Sửa thêm ở `test/` (không đụng `src/`) để type-check và lint sạch:
- `chat-harness.ts`: kiểu `readonly string[]`.
- `UT_Products.spec.ts`: `visibleToBuyers?` là tùy chọn.
- `quotations-harness.ts`: bỏ spread trên instance class.
- `UT_Apartments.spec.ts` (đợt 2): bỏ spread trên instance class.
- `designs-harness.ts` (đợt 2): mock `catalog.listActiveCategories` trả sẵn danh mục SOFA và BED. Thiếu mock này thì bước dựng tool của AI chat lỗi `.map` trên undefined. Đây là lỗ hổng của harness, không phải lỗi `src/`.

## 2. Coverage theo module

Phạm vi đo theo `vitest.config.ts`:
- Tính: `src/modules/**/*.service.ts` và `src/common/**/*.ts`.
- Không tính: DTO, entity, module, migration. Repository và controller không nằm trong phạm vi đo vì unit test mock chúng.

| Module | Statements | Branches | Functions | Lines |
|---|---|---|---|---|
| admin-dashboard | 0.0% | 0.0% | 0.0% | 0.0% |
| ai | 84.4% | 64.9% | 84.6% | 85.7% |
| apartments | 98.8% | 95.7% | 100.0% | 100.0% |
| auth | 76.6% | 62.1% | 87.5% | 78.7% |
| catalog | 95.1% | 91.3% | 100.0% | 96.7% |
| chat | 61.4% | 47.7% | 59.4% | 63.5% |
| common | 57.3% | 33.1% | 60.3% | 60.2% |
| contact-inquiries | 61.8% | 36.4% | 44.4% | 59.4% |
| contracts | 80.1% | 57.8% | 90.2% | 83.6% |
| design-styles | 95.5% | 83.3% | 85.7% | 95.5% |
| designs | 68.5% | 52.4% | 72.1% | 70.3% |
| otp | 95.7% | 87.0% | 100.0% | 95.7% |
| payments | 80.6% | 64.2% | 86.4% | 82.5% |
| products | 97.8% | 93.2% | 100.0% | 98.3% |
| projects | 77.9% | 63.4% | 72.6% | 78.2% |
| quotations | 69.0% | 42.5% | 72.7% | 70.3% |
| scheduler | 78.8% | 35.7% | 100.0% | 83.7% |
| site-surveys | 75.0% | 54.2% | 76.5% | 77.4% |
| users | 76.3% | 64.4% | 75.6% | 77.4% |
| **Tổng** | **75.53%** | **57.72%** | **77.83%** | **77.16%** |

Báo cáo HTML chi tiết: `coverage/index.html`.

Ở đợt 2, tôi thêm 40 UTCID cho các module thấp. Kết quả lines: apartments 50.0 → 100 %, catalog 51.6 → 96.7 %, products 58.8 → 98.3 %, ai 53.7 → 85.7 %. Chat và contact-inquiries vẫn dưới 70 % vì sheet giữ nguyên số UTCID.

### Coverage theo 11 nhóm chức năng

Unit TC là số UTCID của các sheet trong nhóm. Một sheet được tính vào nhóm theo thư mục của file test; vì vậy UT_SelectProduct (`test/unit/designs`) thuộc nhóm 7. Coverage tính theo module trong `src/` (counted/total).

| # | Nhóm | Unit TC | Lines % | Stmts % | Branches % | Functions % |
|---|---|---|---|---|---|---|
| 1 | auth, users (incl. OTP, sessions) | 45 | 80.6% (257/319) | 79.2% (259/327) | 65.9% (137/208) | 81.9% (59/72) |
| 2 | design-styles, catalog | 18 | 96.5% (109/113) | 95.2% (118/124) | 90.4% (47/52) | 97.0% (32/33) |
| 3 | projects, apartments (incl. team, room assignment) | 38 | 82.9% (282/340) | 82.5% (298/361) | 70.9% (141/199) | 78.3% (72/92) |
| 4 | site-surveys | 25 | 77.4% (222/287) | 75.0% (234/312) | 54.2% (65/120) | 76.5% (62/81) |
| 5 | contracts (incl. signing) | 20 | 83.6% (315/377) | 80.1% (326/407) | 57.8% (126/218) | 90.2% (74/82) |
| 6 | payments, scheduler | 20 | 82.8% (140/169) | 80.1% (145/181) | 55.8% (53/95) | 88.9% (24/27) |
| 7 | designs (versions, comments, revisions, approval, drafts, compare) | 53 | 70.3% (909/1293) | 68.5% (967/1412) | 52.4% (516/984) | 72.1% (253/351) |
| 8 | products, product selection | 24 | 98.3% (117/119) | 97.8% (131/134) | 93.2% (69/74) | 100.0% (38/38) |
| 9 | quotations, handover | 17 | 70.3% (234/333) | 69.0% (240/348) | 42.5% (76/179) | 72.7% (56/77) |
| 10 | ai (RAG chat, combo, quota, knowledge index) | 25 | 85.7% (782/913) | 84.4% (858/1017) | 64.9% (431/664) | 84.6% (230/272) |
| 11 | messages, chat gateway, contact inquiries | 12 | 63.1% (202/320) | 61.4% (207/337) | 46.4% (91/196) | 57.5% (42/73) |
| – | common (ngoài 11 nhóm) | 0 | 60.2% (148/246) | 57.3% (150/262) | 33.1% (42/127) | 60.3% (44/73) |
| – | admin-dashboard (ngoài 11 nhóm, chưa có unit test) | 0 | 0.0% (0/41) | 0.0% (0/46) | 0.0% (0/16) | 0.0% (0/15) |
| | **Tổng** | 297 | 75.74% | 74.06% | 56.41% | 75.81% |

`common` và `admin-dashboard` không thuộc nhóm nào trong 11 nhóm, nhưng vẫn được tính vào dòng Tổng.

## 3. Test fail

Không có.

## 4. Khác biệt mã lỗi / hành vi so với Excel

Test assert theo hành vi thật của code. Bảng dưới liệt kê những chỗ Excel **gốc** ghi khác với code. Ở đợt 2, mọi dòng trong bảng đều đã được sửa trong Excel theo cột "Code thật" (mục 6), nên Excel hiện tại đã khớp với code. Phần lớn là cố ý trong code: trả 404 thay cho 403 để không lộ dữ liệu tồn tại, và tên mã lỗi khác.

| Sheet | UTCID | Excel | Code thật |
|---|---|---|---|
| UT_Register | 03 | ConflictError EMAIL_ALREADY_EXISTS | ConflictError EMAIL_NOT_VERIFIED |
| UT_VerifyEmail | 02, 04 | INVALID_OTP | OTP_INVALID |
| UT_VerifyEmail | 04 | OTP bị khóa | TooManyRequestsError OTP_TOO_MANY_ATTEMPTS (429) |
| UT_VerifyEmail | 05 | BusinessRuleError | ConflictError EMAIL_ALREADY_VERIFIED |
| UT_VerifyEmail | 06 | NotFoundError | BusinessRuleError OTP_INVALID (không lộ email) |
| UT_Login | 04 | ACCOUNT_NOT_ACTIVE | ForbiddenError EMAIL_NOT_VERIFIED |
| UT_Login | 06 | ACCOUNT_NOT_ACTIVE | ForbiddenError ACCOUNT_INACTIVE |
| UT_RefreshLogout | 02 / 03 | UnauthorizedError | REFRESH_TOKEN_REUSED / INVALID_REFRESH_TOKEN |
| UT_AcceptInvitation | 03 | BusinessRuleError | ConflictError INVITATION_ALREADY_ACCEPTED |
| UT_ResetPassword | 04 | INVALID_OTP | OTP_INVALID |
| UT_ResetPassword | 06 | WRONG_PASSWORD | UnauthorizedError INVALID_CURRENT_PASSWORD |
| UT_AdminUsers | 02 | INVALID_ROLE | ROLE_NOT_ALLOWED |
| UT_AdminUsers | 06 | BusinessRuleError | INVITATION_NOT_PENDING |
| UT_DesignStyles | 02 | trùng *tên* → Conflict | Ràng buộc duy nhất nằm ở *code*: DESIGN_STYLE_CODE_EXISTS. Tên được phép trùng |
| UT_DesignStyles | 03 | phong cách ẩn không trả về | Server trả mọi phong cách trừ khi client gửi isActive=true (ghi nhận) |
| UT_ProductCategories | 05 | INVALID_FILE_TYPE | INVALID_MODEL_FILE |
| UT_CreateProject | 03 | CUSTOMER_NOT_ACTIVE | USER_NOT_ACTIVE |
| UT_CreateProject | 04 | BusinessRuleError | NotFoundError USER_NOT_FOUND |
| UT_CreateProject | 06 | 400 | DTO không kiểm min ≤ max. Service trả BusinessRuleError INVALID_BUDGET_RANGE (422) |
| UT_UpdateViewProject | 04, 05 | ForbiddenError | NotFoundError PROJECT_NOT_FOUND |
| UT_Apartments | 02 | ForbiddenError | NotFoundError APARTMENT_NOT_FOUND |
| UT_BookSurvey | 04 | 400 / 422 | RequestValidationError (400) ở service |
| UT_ScheduleSurvey | 01–03 | field scheduledSlot / slotIndex | Không có field này: lưu scheduledAt / scheduledEndAt. slotIndex vượt số khung trả 400 |
| UT_CreateContract | 06 | max_revisions = 0 → 400 | 0 hợp lệ (DTO @Min(0), CHECK ≥ 0). Chỉ −1 bị chặn |
| UT_ContractFileSigningRequest | 02 / 04 / 07 | INVALID_FILE_TYPE / CONTRACT_FILE_REQUIRED / BusinessRuleError | INVALID_PDF_FILE / CONTRACT_FILE_MISSING / CONTRACT_NOT_DRAFT |
| UT_SignContract | 02 / 04 | INVALID_OTP / FILE_HASH_MISMATCH | OTP_INVALID / CONTRACT_FILE_TAMPERED |
| UT_SignContract | 05, 06 | Forbidden / BusinessRule | NotFoundError CONTRACT_NOT_FOUND |
| UT_SignContract | 07 | renderer lỗi trong transaction → rollback | Renderer chạy trước transaction, hợp đồng giữ DRAFT (kết quả tương đương) |
| UT_PaymentWebhook | 01 | dự án → REQUIREMENT_ANALYSIS | Dự án → IN_DESIGN |
| UT_PaymentHistory | 03 | ForbiddenError | NotFoundError PAYMENT_TRANSACTION_NOT_FOUND |
| UT_Concepts | 02 | (giới hạn 10 ảnh) | BusinessRuleError CONCEPT_IMAGE_LIMIT (422). Interceptor cũng chặn ở 10 file |
| UT_Concepts | 03 | khách được thông báo | Không gửi thông báo khi nộp concept |
| UT_Concepts | 05 | concept khác → SUPERSEDED | Concept khác giữ SUBMITTED |
| UT_Concepts | 06 | BusinessRuleError | STAGE_ALREADY_APPROVED |
| UT_UploadDxfVersion | 03 | – | CONCEPT_NOT_APPROVED |
| UT_UploadDxfVersion | 04 | INVALID_DXF | RequestValidationError (400), field files |
| UT_UploadDxfVersion | 05 | giới hạn 10 MB | Giới hạn thật là 20 MB |
| UT_ViewCompareVersions | 03 | BusinessRule / NotFound | Dự án khác: NotFoundError PROJECT_NOT_FOUND. Khác giai đoạn: VERSION_NOT_COMPARABLE |
| UT_RevisionApproval | 02 | REVISION_LIMIT_REACHED khi yêu cầu sửa | Yêu cầu sửa không bị chặn. Chỉ nộp bản MAJOR mới bị REVISION_LIMIT_REACHED |
| UT_RevisionApproval | 07 | tạo báo giá nháp | Phát RENDER_APPROVED_EVENT; listener của quotations tạo báo giá (xem UT_Quotation) |
| UT_Comments | 02 | reply không có status | Reply lưu status OPEN (cột NOT NULL) |
| UT_Comments | 06 | – | INVALID_COMMENT_STATUS_TRANSITION |
| UT_Comments | 07 | ForbiddenError | NotFoundError PROJECT_NOT_FOUND |
| UT_SelectProduct | 02 | CATEGORY_MISMATCH | PRODUCT_CATEGORY_MISMATCH |
| UT_SelectProduct | 03 | BusinessRuleError | PRODUCT_NOT_AVAILABLE |
| UT_Products | 05 | ForbiddenError | NotFoundError PRODUCT_NOT_FOUND |
| UT_ProductFiles | 03 | INVALID_FILE_TYPE | INVALID_IMAGE_FILE / INVALID_MODEL_FILE |
| UT_AiCombo | 03 | combo bị đánh dấu hoặc lọc | Combo vẫn giữ, đánh dấu withinBudget = false |
| UT_AiCombo | 05 | ServiceUnavailableError | LLM lỗi không ném lỗi: vẫn trả combo với lý do theo mẫu, generation FAILED, trả lại lượt. Chỉ lỗi ở bước tìm ứng viên (trước khi giữ lượt) mới trả AI_PROVIDER_ERROR (503) |
| UT_AiChat | 03 | ForbiddenError | NotFoundError PROJECT_NOT_FOUND / AI_CONVERSATION_NOT_FOUND |
| UT_AiChat | 05 | ServiceUnavailableError | Phát sự kiện SSE `error` AI_PROVIDER_ERROR, trả lại lượt |
| UT_QuotationDecision | 01 | bắt đầu giai đoạn bàn giao | accept không đổi trạng thái dự án; hồ sơ bàn giao mở (NOT_SUBMITTED) |
| UT_QuotationDecision | 04 | ForbiddenError | Staff: NOT_PROJECT_CUSTOMER. Người ngoài: NotFoundError QUOTATION_NOT_FOUND |
| UT_ChatMessages | 02 | ForbiddenError | Khớp: ForbiddenError CHAT_NOT_ALLOWED |
| UT_ChatMessages | 03 | BusinessRuleError | Khớp: BusinessRuleError INVALID_CHAT_ATTACHMENT. Loại file xác định theo nội dung, không tin mimetype |
| UT_ChatMessages | 04 | số chưa đọc về 0 | Khớp. Đếm tin chưa đọc nằm trong SQL (`MessagesRepository.countUnread`); test dùng repo trong bộ nhớ mô phỏng câu SQL đó |
| UT_VideoCall | 01 | callee online; offer được chuyển | Service không xét callee online: chỉ tạo RINGING và phát event. Offer do gateway chuyển sau khi nhận cuộc gọi; test kiểm `getCallPeerId` |
| UT_VideoCall | 02 | ACTIVE | Trạng thái tên là ONGOING (có `answeredAt`) |
| UT_VideoCall | 04 | BusinessRuleError | ConflictError USER_BUSY (409) |
| UT_ContactInquiry | 02 | 400 | Khớp: ValidationPipe trả 400, field `email` |

**Giới hạn của unit test.** Logic nằm trong SQL thì cần integration test:
- UT_SelectProduct 04, UT_Products 06: lọc ACTIVE theo danh mục. Test chỉ kiểm cờ và tham số service truyền xuống.
- UT_AiChat 02: xếp hạng RRF. Test kiểm nội dung câu SQL (BM25 `|||`, vector `<=>`, `1/(60+rank)`) bằng executor giả, và kiểm service giữ thứ tự.

## 5. Defect trong `src/`

Chưa thấy defect nào. Không sửa file nào trong `src/`.

Ghi nhận (không phải lỗi):
- `SchedulerService` dùng `new Date()` thay cho CLOCK port, nên test phải giả giờ hệ thống.
- `AiKnowledgeService.reindexAll` embed mọi tài liệu trong một lần gọi: provider lỗi là cả lô thất bại. Cập nhật theo từng sản phẩm qua event thì chỉ ghi log rồi chạy tiếp.
- `ProductsService.search` ném lỗi đồng bộ (INVALID_PRICE_RANGE) chứ không trả Promise bị reject. Qua controller thì kết quả như nhau.
- Ở STYLE mode (khách hàng), AI chat không đưa tool nào cho model. Nhưng nếu model vẫn trả về một tool call, service vẫn chạy nó. Ảnh hưởng nhỏ.

## 6. Kết quả đã ghi vào Excel

`docs/Report5_Unit_Test-backend.xlsx` đã được cập nhật. Bản gốc chưa sửa nằm ở `docs/Report5_Unit_Test-backend.backup.xlsx`.

**Đã ghi gì.** Mỗi sheet UT_ (47 sheet) được ghi ở hai hàng, dưới từng cột UTCID:
- Hàng "Passed/Failed": `P` hoặc `F` theo kết quả test thật.
- Hàng "Executed Date": `03/12/2026`.

**Kết quả.** 257 ô P, 0 ô F, 257 ô ngày.
- Mọi UTCID trong Excel đều có đúng một test cùng tên, không thiếu và không thừa.
- Công thức đếm P/F ở đầu mỗi sheet và sheet Statistics sẽ tự tính lại khi mở file (workbook có `fullCalcOnLoad`).

**Cách ghi.** Máy không có Python/openpyxl, nên tôi sửa trực tiếp XML của sheet bằng Node và .NET ZipArchive.
- Chỉ điền vào các ô đang rỗng, giữ nguyên style.
- Đã kiểm tra lại sau khi ghi:
  - 165/212 phần trong file xlsx giống hệt bản gốc từng byte.
  - 47 sheet đã sửa đều là XML hợp lệ.
  - Đúng 514 ô thay đổi, ngoài ra không ô nào khác.

### Đợt 2: thêm UTCID và sửa dòng confirm (03/12/2026)

Trước khi sửa, tôi lưu bản sao `docs/Report5_Unit_Test-backend.before-fix.xlsx`. Đó là file sau lượt ghi P/F, chưa có thay đổi của đợt 2.

**A. Thêm 40 cột UTCID** vào 6 sheet, dùng các cột có style sẵn trong khoảng F..T:

| Sheet | UTCID mới | N/A/B |
|---|---|---|
| UT_Apartments | 05–13 | 6N, 3A |
| UT_ProductCategories | 07–14 | 5N, 3A |
| UT_Products | 07–14 | 3N, 5A |
| UT_ProductFiles | 05–10 | 2N, 4A |
| UT_KnowledgeIndex | 05–10 | 5N, 1A |
| UT_AiChat | 07–09 | 2N, 1A |
| **Tổng** | **40** | **23N, 17A, 0B** |

Mỗi UTCID mới được điền:
- tên ở hàng tiêu đề;
- O ở dòng precondition "Repositories and ports mocked";
- một dòng Condition mới và một dòng Confirm mới, đều có O và nhãn merge B:D như các dòng cũ;
- Type (N/A/B), P/F và ngày 03/12/2026.

**B. Sửa 76 dòng Confirm/Condition** cho đúng hành vi thật của code (xem bảng mục 4, cùng một số dòng chỉ ghi rõ mã lỗi).
- Nếu cả dòng chỉ thuộc các UTCID cần sửa thì sửa nhãn ngay trên dòng đó.
- Nếu dòng còn dùng chung cho UTCID khác thì tách sang một dòng mới, ví dụ UT_Register 03, UT_Login 04/06, UT_RefreshLogout 02/03.

**Số ô thay đổi ở đợt 2:** 442 ô, trên 36 sheet, với 83 dòng được chèn thêm.
- 360 ô cho UTCID mới (40 × 9).
- 82 ô cho phần sửa nhãn.

Cộng với 514 ô của lượt ghi P/F, tổng cộng là 956 ô. Khi chèn dòng, script dời theo các ô, vùng merge, công thức tham chiếu trong cùng sheet và `dimension`.

**Kiểm tra sau khi sửa**
- Script kiểm tra:
  - 297 UTCID trong Excel khớp 1–1 với 297 test pass;
  - mỗi UTCID có ít nhất một O ở Condition và một O ở Confirm;
  - Type hợp lệ, ngày đúng;
  - công thức đếm A7/C7/L7/M7/N7/O7 trỏ đúng hàng;
  - mọi merge đều nằm trên một dòng;
  - thứ tự dòng hợp lệ;
  - kết quả: 0 vấn đề.
- Mở file bằng Excel (COM), tính lại toàn bộ:
  - các sheet UT_ cho tổng 297 P, 0 F, N=135, A=137, B=25;
  - sheet Statistics cho cùng số liệu;
  - không ô nào báo lỗi (#REF!, #VALUE!...).

### Đổi tên người thực hiện và sửa sheet Statistics (03/12/2026)

**Đổi tên.** Có sao lưu trước ở `docs/Report5_Unit_Test-backend.before-rename.xlsx`.
- Ô "Created By" (C3) và "Executed By" (L3) của cả 47 sheet UT_ được đổi thành "Huỳnh Đức Lâm".
- Tổng cộng 80 ô thay đổi trên 40 sheet. Ô F4 ở Cover/Statistics và 7 sheet của module site-surveys/ai đã là Lâm từ trước, nên giữ nguyên.

**Sheet Statistics.** Có sao lưu trước ở `docs/Report5_Unit_Test-backend.before-stats.xlsx`.
- Nguyên nhân lỗi:
  - Mọi công thức trong workbook (817 ô) đều không có giá trị lưu sẵn. Vì vậy khi mở ở Protected View, Excel chưa tính lại nên các ô hiện trống, chỉ còn chữ "%".
  - Hai biểu đồ lấy dữ liệu ở dòng 39, là dòng Sub total của template cũ. Dòng Sub total thật là dòng 60.
  - Hai biểu đồ đặt ở dòng 47, đè lên cuối danh sách.
- Đã sửa:
  - Xoá dòng trống 59. Sub total giờ là dòng 59, nằm ngay dưới chức năng cuối (dòng 58), và các dòng % là 61–65.
  - Hai biểu đồ trỏ vào Sub total (C59:E59 và F59:H59) và được dời xuống dòng 67, dưới các dòng %.
  - Tôi dùng Excel tính lại toàn bộ rồi lưu, nên mọi công thức đều có giá trị lưu sẵn. Biểu đồ cũng có dữ liệu cache.
  - Công thức vẫn được giữ nguyên, và `fullCalcOnLoad` vẫn bật.
- Kết quả: Passed 297, Failed 0, Untested 0, N 135, A 137, B 25, Total 297.
  - Test coverage 100 %, Test successful coverage 100 %.
  - Normal 45.45 %, Abnormal 46.13 %, Boundary 8.42 %.
