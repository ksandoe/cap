/**
 * survey.ts — the consent survey (work package 7). See services/survey/surveyService.ts.
 *
 * POST /survey/start     — student session token; returns the survey address with a ticket
 * POST /survey/resolve   — Qualtrics, X-CAP-Survey-Secret; the ticket's learner key
 * POST /survey/complete  — Qualtrics, X-CAP-Survey-Secret; first completion wins, posts 1.0
 * GET  /survey/done      — the end-of-survey page
 */
import { asyncRouter } from '../middleware/asyncRouter';
import { authMiddleware } from '../middleware/auth';
import {
  startSurvey, requireSurveySecret, resolveSurvey, completeSurvey, surveyDone,
} from '../services/survey/surveyService';

export const surveyRouter = asyncRouter();

surveyRouter.post('/start',    authMiddleware, startSurvey);
surveyRouter.post('/resolve',  requireSurveySecret, resolveSurvey);
surveyRouter.post('/complete', requireSurveySecret, completeSurvey);
surveyRouter.get( '/done',     surveyDone);
