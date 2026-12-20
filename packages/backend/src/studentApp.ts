/** The student function's app: the launch, the student API and the student app. */
import { buildApp } from './appBuilder';
import { mountStudentRoutes } from './studentRoutes';

export const app = buildApp('student', { student: mountStudentRoutes });
