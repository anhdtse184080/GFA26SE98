import { RequestMethod } from '@nestjs/common';
import { METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants.js';
import { ModulesContainer } from '@nestjs/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { IS_PUBLIC_KEY, ROLES_KEY } from '../../../src/common/auth/decorators.js';
import type { RoleCode } from '../../../src/common/auth/role-code.js';
import { createE2eApp, type E2eContext } from '../../helpers/e2e/app.js';
import {
  as,
  createContract,
  getContract,
  milestoneOf,
  projectWithRender,
  signContract,
  st,
  surveyedProject,
} from '../../helpers/e2e/flows.js';

const ROLES: RoleCode[] = ['ADMIN', 'STAFF', 'DESIGNER', 'CUSTOMER', 'SUPPLIER'];
const DUMMY_ID = '00000000-0000-4000-8000-000000000000';

interface RouteInfo {
  method: string;
  path: string;
  isPublic: boolean;
  roles: RoleCode[] | null;
}

/** Mọi route HTTP của app đọc từ metadata Nest (đường dẫn, phương thức, @Public, @Roles) – không khai báo tay. */
function collectRoutes(ctx: E2eContext): RouteInfo[] {
  const routes: RouteInfo[] = [];
  for (const mod of ctx.app.get(ModulesContainer).values()) {
    for (const wrapper of mod.controllers.values()) {
      const ctrl = wrapper.metatype as (new (...args: unknown[]) => unknown) | null;
      if (!ctrl) continue;
      const base = ([] as string[]).concat(Reflect.getMetadata(PATH_METADATA, ctrl) ?? '')[0];
      for (const name of Object.getOwnPropertyNames(ctrl.prototype)) {
        const fn = (ctrl.prototype as Record<string, unknown>)[name];
        if (typeof fn !== 'function' || name === 'constructor') continue;
        const sub = Reflect.getMetadata(PATH_METADATA, fn) as string | string[] | undefined;
        if (sub === undefined) continue;
        const verb = Reflect.getMetadata(METHOD_METADATA, fn) as RequestMethod;
        const path =
          '/' +
          [base, ([] as string[]).concat(sub)[0]]
            .map((p) => p.replace(/^\/+|\/+$/g, ''))
            .filter(Boolean)
            .join('/');
        routes.push({
          method: RequestMethod[verb].toLowerCase(),
          path: path.replace(/:\w+/g, DUMMY_ID),
          isPublic: Boolean(Reflect.getMetadata(IS_PUBLIC_KEY, fn) ?? Reflect.getMetadata(IS_PUBLIC_KEY, ctrl)),
          roles: (Reflect.getMetadata(ROLES_KEY, fn) ?? Reflect.getMetadata(ROLES_KEY, ctrl) ?? null) as RoleCode[] | null,
        });
      }
    }
  }
  return routes;
}

/** ST-NFR04 (xác thực / phân quyền) và ST-NFR07 (độ tin cậy thanh toán: idempotent + rollback). */
describe('Non-functional: security & reliability (ST-NFR)', () => {
  let ctx: E2eContext;

  beforeAll(async () => {
    ctx = await createE2eApp();
  });
  afterAll(async () => {
    await ctx?.close();
  });

  const call = (method: string, path: string) =>
    (ctx.http() as unknown as Record<string, (p: string) => ReturnType<ReturnType<E2eContext['http']>['get']>>)[method](path);

  it('ST-NFR04 - mọi route không @Public: thiếu token → 401; route có @Roles: token sai role → 403', async () => {
    const routes = collectRoutes(ctx);
    const protectedRoutes = routes.filter((r) => !r.isPublic);
    expect(protectedRoutes.length).toBeGreaterThan(100);
    const problems: string[] = [];
    for (const r of protectedRoutes) {
      const res = await call(r.method, r.path);
      if (res.status !== 401) problems.push(`${r.method.toUpperCase()} ${r.path} không token → ${res.status}`);
    }
    for (const r of protectedRoutes.filter((x) => x.roles && x.roles.length < ROLES.length)) {
      const outsider = ROLES.find((role) => !r.roles!.includes(role))!;
      const res = await call(r.method, r.path).set(await as(ctx, outsider));
      if (res.status !== 403) problems.push(`${r.method.toUpperCase()} ${r.path} role ${outsider} → ${res.status}`);
    }
    expect(problems).toEqual([]);
  });

  it('ST-NFR07 - webhook PayOS gửi trùng đồng thời → chỉ 1 giao dịch SUCCESS; lỗi giữa transaction duyệt phối cảnh → rollback toàn bộ', async () => {
    // (a) Idempotent: 3 webhook giống nhau tới cùng lúc.
    const project = await surveyedProject(ctx);
    const contract = await createContract(ctx, project.id);
    await signContract(ctx, contract.id);
    const deposit = milestoneOf(contract, 'DEPOSIT');
    const link = await ctx
      .http()
      .post(`/payment-milestones/${deposit.id}/payments`)
      .set(await as(ctx, 'CUSTOMER'))
      .expect(st(201));
    const orderCode = Number(link.body.transaction.gatewayTxnRef);
    ctx.fakes.payments.markPaid(orderCode);
    const hook = ctx.fakes.payments.buildWebhook({ orderCode, amount: 9_000_000 });
    const results = await Promise.all(
      [1, 2, 3].map(() => ctx.http().post('/payments/webhooks/payos').send(hook)),
    );
    expect(results.map((r) => r.status)).toEqual([200, 200, 200]);
    const [row] = await ctx.db.query(
      `SELECT count(*) FILTER (WHERE status = 'SUCCESS')::int AS ok FROM payment_transactions WHERE milestone_id = $1`,
      [deposit.id],
    );
    expect(row.ok).toBe(1);
    expect(milestoneOf(await getContract(ctx, project.id), 'DEPOSIT').status).toBe('PAID');

    // (b) Rollback: chặn ghi bảng quotations → duyệt phối cảnh lỗi, không trạng thái nào bị đổi dở dang.
    const { project: p2, render } = await projectWithRender(ctx);
    await ctx.db.query(`ALTER TABLE quotations ADD CONSTRAINT e2e_block_insert CHECK (false) NOT VALID`);
    try {
      const failed = await ctx.http().post(`/design-versions/${render.id}/approval`).set(await as(ctx, 'CUSTOMER'));
      expect(failed.status).toBeGreaterThanOrEqual(500);
      const v = await ctx.http().get(`/design-versions/${render.id}`).set(await as(ctx, 'CUSTOMER')).expect(st(200));
      expect(v.body.status).toBe('SUBMITTED');
      const p = await ctx.http().get(`/projects/${p2.id}`).set(await as(ctx, 'STAFF')).expect(st(200));
      expect(p.body.status).toBe('PRODUCT_SELECTION');
      expect(milestoneOf(await getContract(ctx, p2.id), 'RENDER_3D').status).toBe('PENDING');
    } finally {
      await ctx.db.query(`ALTER TABLE quotations DROP CONSTRAINT IF EXISTS e2e_block_insert`);
    }
    const ok = await ctx.http().post(`/design-versions/${render.id}/approval`).set(await as(ctx, 'CUSTOMER')).expect(st(200));
    expect(ok.body.status).toBe('APPROVED');
  });
});
