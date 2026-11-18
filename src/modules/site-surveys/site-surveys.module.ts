import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { ApartmentsModule } from '../apartments/apartments.module.js';
import { ProjectsModule } from '../projects/projects.module.js';
import { SiteSurveyFloor } from './entities/site-survey-floor.entity.js';
import { SiteSurvey } from './entities/site-survey.entity.js';
import { SiteSurveyMeasurementsService } from './site-survey-measurements.service.js';
import { SiteSurveysController } from './site-surveys.controller.js';
import { SiteSurveysRepository } from './site-surveys.repository.js';
import { SiteSurveysService } from './site-surveys.service.js';

/** `site_surveys` + `site_survey_floors`. Phụ thuộc `projects` (quyền, gắn căn), `apartments` (tạo / cập nhật căn). */
@Module({
  imports: [
    TypeOrmModule.forFeature([SiteSurvey, SiteSurveyFloor]),
    ProjectsModule,
    ApartmentsModule,
  ],
  controllers: [SiteSurveysController],
  providers: [
    SiteSurveysService,
    SiteSurveyMeasurementsService,
    SiteSurveysRepository,
  ],
  exports: [SiteSurveysService],
})
export class SiteSurveysModule {}
