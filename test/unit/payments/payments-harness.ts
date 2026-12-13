import type { Contract } from '../../../src/modules/contracts/entities/contract.entity.js';
import type { PaymentMilestone } from '../../../src/modules/contracts/entities/payment-milestone.entity.js';
import type { ProjectStatus } from '../../../src/modules/projects/entities/project.entity.js';
import { PaymentTransaction } from '../../../src/modules/payments/entities/payment-transaction.entity.js';
import { PaymentsRepository } from '../../../src/modules/payments/payments.repository.js';
import { PaymentsService } from '../../../src/modules/payments/payments.service.js';
import {
  build,
  FakePaymentGateway,
  fakeConfig,
  mockOf,
  uuid,
} from '../../helpers/index.js';
import { createContractsHarness } from '../contracts/contracts-harness.js';
import { ProjectNotificationsService } from '../../../src/modules/projects/project-notifications.service.js';

/**
 * PaymentsService thật trên ContractsService / ProjectsService thật (repo trong bộ nhớ) và FakePaymentGateway.
 * Mặc định: hợp đồng ACTIVE với 4 đợt chuẩn; dự án ở `projectStatus`.
 */
export async function createPaymentsHarness(
  options: { projectStatus?: ProjectStatus } = {},
) {
  const c = createContractsHarness({
    projectStatus: options.projectStatus ?? 'CONTRACT_PENDING',
  });
  const contract = await c.addContract({
    status: 'ACTIVE',
    esignStatus: 'AWAITING_CUSTOMER',
  });
  contract.esignStatus = 'SIGNED';

  const allMilestones = () =>
    [...c.store.values()].flatMap((k: Contract) => k.milestones ?? []);
  c.repo.findMilestoneById.mockImplementation((id) =>
    Promise.resolve(allMilestones().find((m) => m.id === id) ?? null),
  );
  c.repo.findMilestoneByIdForUpdate.mockImplementation((id) =>
    Promise.resolve(allMilestones().find((m) => m.id === id) ?? null),
  );

  const txStore = new Map<string, PaymentTransaction>();
  const repo = mockOf(PaymentsRepository);
  repo.findById.mockImplementation((id) => Promise.resolve(txStore.get(id) ?? null));
  repo.findByIdForUpdate.mockImplementation((id) =>
    Promise.resolve(txStore.get(id) ?? null),
  );
  repo.findByGatewayRef.mockImplementation((gateway, ref) =>
    Promise.resolve(
      [...txStore.values()].find(
        (t) => t.gateway === gateway && t.gatewayTxnRef === ref,
      ) ?? null,
    ),
  );
  repo.findPendingByMilestone.mockImplementation((milestoneId) =>
    Promise.resolve(
      [...txStore.values()].filter(
        (t) => t.milestoneId === milestoneId && t.status === 'PENDING',
      ),
    ),
  );
  repo.create.mockImplementation((input) => {
    const tx = build(PaymentTransaction, {
      ...input,
      id: uuid(),
      note: null,
      createdAt: c.clock.now(),
      completedAt: null,
    });
    txStore.set(tx.id, tx);
    return Promise.resolve(tx);
  });

  const gateway = new FakePaymentGateway();
  const service = new PaymentsService(
    repo,
    c.contracts,
    c.users,
    c.uow,
    fakeConfig(),
    c.clock,
    c.mailer,
    gateway,
    new ProjectNotificationsService(c.users, c.mailer),
  );

  const milestone = (stage: PaymentMilestone['stageType']) =>
    contract.milestones!.find((m) => m.stageType === stage)!;

  /** Giao dịch PENDING đã có link trên cổng. */
  const addPendingTransaction = (m: PaymentMilestone, orderCode = 1_000_001) => {
    const tx = build(PaymentTransaction, {
      id: uuid(),
      milestoneId: m.id,
      type: 'PAYMENT',
      amount: m.amount,
      payerId: c.customer.id,
      gateway: 'PAYOS',
      gatewayTxnRef: String(orderCode),
      status: 'PENDING',
      note: null,
      createdAt: c.clock.now(),
      completedAt: null,
    });
    txStore.set(tx.id, tx);
    gateway.payments.set(orderCode, {
      status: 'PENDING',
      amount: Number(m.amount),
      amountPaid: 0,
    });
    return tx;
  };

  return {
    ...c,
    payments: service,
    paymentsRepo: repo,
    txStore,
    gateway,
    contract,
    milestone,
    addPendingTransaction,
  };
}
