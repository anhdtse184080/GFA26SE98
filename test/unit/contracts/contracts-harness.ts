import { createHash } from 'node:crypto';
import { ContractSigningService } from '../../../src/modules/contracts/contract-signing.service.js';
import { ContractsRepository } from '../../../src/modules/contracts/contracts.repository.js';
import { ContractsService } from '../../../src/modules/contracts/contracts.service.js';
import { Contract } from '../../../src/modules/contracts/entities/contract.entity.js';
import { PaymentMilestone } from '../../../src/modules/contracts/entities/payment-milestone.entity.js';
import { OtpService } from '../../../src/modules/otp/otp.service.js';
import type { ProjectStatus } from '../../../src/modules/projects/entities/project.entity.js';
import {
  authOf,
  build,
  FakeContractPdfRenderer,
  FakeMailer,
  fakeConfig,
  InMemoryFileStorage,
  InMemoryOtpRepository,
  makeContract,
  makeProject,
  makeUser,
  mockOf,
  pdfBytes,
  uuid,
} from '../../helpers/index.js';
import { createProjectsHarness } from '../projects/projects-harness.js';

/**
 * ContractsService + ContractSigningService thật; ProjectsService / UsersService / OtpService thật trên repo trong bộ nhớ.
 * ContractsRepository: Map hợp đồng (đối tượng sửa tại chỗ, các hàm save* chỉ ghi nhận lời gọi).
 */
export function createContractsHarness(
  options: { projectStatus?: ProjectStatus; surveyed?: boolean } = {},
) {
  const customer = makeUser('CUSTOMER');
  const staff = makeUser('STAFF');
  const lead = makeUser('DESIGNER');
  const project = makeProject(options.projectStatus ?? 'DRAFT', {
    customerId: customer.id,
    staffId: staff.id,
    designerId: lead.id,
    apartmentId: options.surveyed === false ? null : uuid(),
  });
  const p = createProjectsHarness({
    users: [customer, staff, lead],
    projects: [project],
  });

  const store = new Map<string, Contract>();
  const repo = mockOf(ContractsRepository);
  repo.findById.mockImplementation((id) => Promise.resolve(store.get(id) ?? null));
  repo.findByIdForUpdate.mockImplementation((id) =>
    Promise.resolve(store.get(id) ?? null),
  );
  repo.findByProjectId.mockImplementation((projectId) =>
    Promise.resolve(
      [...store.values()].find((c) => c.projectId === projectId) ?? null,
    ),
  );
  repo.existsByContractNo.mockResolvedValue(false);
  repo.create.mockImplementation((input, milestones) => {
    if ([...store.values()].some((c) => c.projectId === input.projectId)) {
      return Promise.resolve({ conflict: 'projectId' } as never);
    }
    const id = uuid();
    const contract = makeContract('DRAFT', {
      ...input,
      id,
      milestones: milestones.map((m) =>
        build(PaymentMilestone, {
          ...m,
          id: uuid(),
          contractId: id,
          approvedVersionId: null,
          reviewDeadline: null,
          autoApproved: false,
          approvedAt: null,
          invoicedAt: null,
          dueDate: null,
          paidAt: null,
        }),
      ),
    });
    store.set(id, contract);
    return Promise.resolve({ contract } as never);
  });
  repo.saveTerms.mockImplementation((contract, milestones) => {
    if (milestones) {
      contract.milestones = milestones.map((m) =>
        build(PaymentMilestone, { ...m, id: uuid(), contractId: contract.id }),
      );
    }
    return Promise.resolve();
  });
  repo.insertSignature.mockResolvedValue(true);

  const storage = new InMemoryFileStorage();
  const pdf = new FakeContractPdfRenderer();
  const mailer = new FakeMailer();
  const otpRepo = new InMemoryOtpRepository();
  const otp = new OtpService(otpRepo.asRepository(), p.clock, p.uow, fakeConfig());
  const contracts = new ContractsService(
    repo,
    p.projects,
    p.users,
    p.uow,
    p.clock,
    storage,
    pdf,
    mailer,
    fakeConfig(),
  );
  const signing = new ContractSigningService(
    repo,
    contracts,
    p.projects,
    p.users,
    otp,
    p.uow,
    p.clock,
    storage,
    pdf,
    mailer,
  );

  /** Hợp đồng DRAFT của dự án, kèm PDF chưa ký đã lưu (hash khớp) nếu `withFile`. */
  const addContract = async (
    overrides: Partial<Contract> = {},
    withFile = true,
  ) => {
    const id = overrides.id ?? uuid();
    const contract = makeContract('DRAFT', {
      projectId: project.id,
      createdById: staff.id,
      ...overrides,
      id,
    });
    if (!overrides.milestones) {
      contract.milestones!.forEach((m) => (m.contractId = id));
    }
    if (withFile) {
      const data = pdfBytes(`contract ${id}`);
      const key = `contracts/${id}/unsigned-1.pdf`;
      await storage.save(key, data, 'application/pdf');
      contract.unsignedFileKey = key;
      contract.unsignedFileName = 'contract.pdf';
      contract.unsignedFileHash = createHash('sha256').update(data).digest('hex');
    }
    store.set(id, contract);
    return contract;
  };

  return {
    ...p,
    contracts,
    signing,
    repo,
    store,
    storage,
    pdf,
    mailer,
    otp,
    otpRepo,
    project,
    customer,
    staff,
    lead,
    asCustomer: authOf(customer),
    asStaff: authOf(staff),
    asLead: authOf(lead),
    addContract,
  };
}
