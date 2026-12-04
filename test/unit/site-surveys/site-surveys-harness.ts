import { SiteSurveyFloor } from '../../../src/modules/site-surveys/entities/site-survey-floor.entity.js';
import { SiteSurvey } from '../../../src/modules/site-surveys/entities/site-survey.entity.js';
import { SiteSurveyMeasurementsService } from '../../../src/modules/site-surveys/site-survey-measurements.service.js';
import { SiteSurveysRepository } from '../../../src/modules/site-surveys/site-surveys.repository.js';
import { SiteSurveysService } from '../../../src/modules/site-surveys/site-surveys.service.js';
import type { ProjectStatus } from '../../../src/modules/projects/entities/project.entity.js';
import {
  authOf,
  build,
  FakeMailer,
  InMemoryFileStorage,
  makeProject,
  makeUser,
  mockOf,
  uuid,
} from '../../helpers/index.js';
import { createProjectsHarness } from '../projects/projects-harness.js';

/** Khung giờ trong tương lai so với FakeClock (2026-12-01T03:00Z). */
export const FUTURE_SLOTS = [
  { startAt: '2026-12-05T02:00:00.000Z', endAt: '2026-12-05T04:00:00.000Z' },
  { startAt: '2026-12-06T02:00:00.000Z', endAt: '2026-12-06T04:00:00.000Z' },
  { startAt: '2026-12-07T02:00:00.000Z', endAt: '2026-12-07T04:00:00.000Z' },
  { startAt: '2026-12-08T02:00:00.000Z', endAt: '2026-12-08T04:00:00.000Z' },
];

export const LOCATION = {
  propertyType: 'APARTMENT' as const,
  buildingName: 'Vinhomes Central Park',
  address: '208 Nguyễn Hữu Cảnh, Bình Thạnh',
  tower: 'L1',
  unitNo: '12.05',
  floorNo: 12,
};

export function makeSurvey(
  projectId: string,
  overrides: Partial<SiteSurvey> = {},
): SiteSurvey {
  return build(SiteSurvey, {
    id: uuid(),
    projectId,
    requestedById: uuid(),
    status: 'REQUESTED',
    proposedSlots: FUTURE_SLOTS.slice(0, 2),
    customerNote: null,
    scheduledAt: null,
    scheduledEndAt: null,
    scheduledById: null,
    ...LOCATION,
    layoutCode: null,
    bedroomCount: null,
    bathroomCount: null,
    measuredTotalArea: null,
    leadNote: null,
    rejectionReason: null,
    cancelReason: null,
    cancelledById: null,
    apartmentId: null,
    submittedAt: null,
    confirmedAt: null,
    cancelledAt: null,
    floors: [],
    ...overrides,
  });
}

export function makeSurveyFloor(
  surveyId: string,
  overrides: Partial<SiteSurveyFloor> = {},
): SiteSurveyFloor {
  return build(SiteSurveyFloor, {
    id: uuid(),
    surveyId,
    level: 1,
    name: 'Tầng 1',
    floorHeightMm: 3000,
    measuredArea: '75.50',
    note: null,
    rooms: [],
    photos: [],
    ...overrides,
  });
}

/**
 * SiteSurveysService + SiteSurveyMeasurementsService thật, ProjectsService thật (kiểm quyền thật) trên repo trong bộ nhớ.
 * Dự án mặc định: DRAFT, chưa có căn, đã có Lead; kèm quan hệ customer / staff / designer.user để gửi email.
 */
export function createSurveysHarness(
  options: { status?: ProjectStatus; withLead?: boolean; apartmentId?: string | null } = {},
) {
  const customer = makeUser('CUSTOMER');
  const staff = makeUser('STAFF');
  const lead = makeUser('DESIGNER');
  const project = makeProject(options.status ?? 'DRAFT', {
    customerId: customer.id,
    staffId: staff.id,
    designerId: options.withLead === false ? null : lead.id,
    apartmentId: options.apartmentId ?? null,
    customer,
    staff,
    designer:
      options.withLead === false
        ? undefined
        : ({ userId: lead.id, user: lead } as never),
  });
  const p = createProjectsHarness({
    users: [customer, staff, lead],
    projects: [project],
  });

  const surveyStore = new Map<string, SiteSurvey>();
  const floorStore = new Map<string, SiteSurveyFloor>();
  const repo = mockOf(SiteSurveysRepository);
  repo.findById.mockImplementation((id) =>
    Promise.resolve(surveyStore.get(id) ?? null),
  );
  repo.findByIdForUpdate.mockImplementation((id) =>
    Promise.resolve(surveyStore.get(id) ?? null),
  );
  repo.save.mockImplementation((s) => {
    surveyStore.set(s.id, s);
    return Promise.resolve();
  });
  repo.createIfNoActive.mockImplementation((input) => {
    const active = [...surveyStore.values()].some(
      (s) => s.projectId === input.projectId && s.status !== 'CANCELLED',
    );
    if (active) return Promise.resolve(null);
    const survey = makeSurvey(input.projectId, { ...input, status: 'REQUESTED' });
    surveyStore.set(survey.id, survey);
    return Promise.resolve(survey);
  });
  repo.findFloors.mockImplementation((surveyId) =>
    Promise.resolve(
      [...floorStore.values()].filter((f) => f.surveyId === surveyId),
    ),
  );
  repo.findFloorById.mockImplementation((id) =>
    Promise.resolve(floorStore.get(id) ?? null),
  );
  repo.saveFloors.mockImplementation((floors) => {
    for (const f of floors) floorStore.set(f.id, f);
    return Promise.resolve();
  });
  repo.createFloors.mockImplementation((floors) => {
    const created = floors.map((f) =>
      makeSurveyFloor(f.surveyId, { ...f, photos: [] }),
    );
    for (const f of created) floorStore.set(f.id, f);
    return Promise.resolve(created);
  });
  repo.deleteFloors.mockImplementation((ids) => {
    for (const id of ids) floorStore.delete(id);
    return Promise.resolve();
  });

  const mailer = new FakeMailer();
  const storage = new InMemoryFileStorage();
  const service = new SiteSurveysService(
    repo,
    p.projects,
    p.apartments,
    p.uow,
    p.clock,
    mailer,
  );
  const measurements = new SiteSurveyMeasurementsService(
    repo,
    service,
    p.projects,
    p.uow,
    p.clock,
    storage,
  );

  const addSurvey = (overrides: Partial<SiteSurvey> = {}) => {
    const survey = makeSurvey(project.id, overrides);
    surveyStore.set(survey.id, survey);
    return survey;
  };
  const addFloor = (surveyId: string, overrides: Partial<SiteSurveyFloor> = {}) => {
    const floor = makeSurveyFloor(surveyId, overrides);
    floorStore.set(floor.id, floor);
    return floor;
  };

  return {
    ...p,
    service,
    measurements,
    repo,
    surveyStore,
    floorStore,
    mailer,
    storage,
    project,
    customer,
    staff,
    lead,
    asCustomer: authOf(customer),
    asStaff: authOf(staff),
    asLead: authOf(lead),
    addSurvey,
    addFloor,
  };
}
