/**
 * recipe.ts — Instructional recipe routes
 *
 * Student function:
 *   GET  /recipe/:moduleId              — the active recipe for a module (the wizard needs it)
 *
 * Admin function (mounted at /admin/recipe, behind the admin token):
 *   GET  /admin/recipe                  — every recipe version across modules
 *   POST /admin/recipe                  — create or update a recipe (authoring mode)
 *   GET  /admin/recipe/:moduleId        — the active recipe for a module
 *   GET  /admin/recipe/:moduleId/list   — list versions for a module
 *   POST /admin/recipe/:moduleId/preview-checkin
 *
 * Authoring is not mounted on the student function at all.
 */
import { asyncRouter } from '../middleware/asyncRouter';
import { requireRole } from '../middleware/requireRole';
import { getRecipe, getActivityRecipe, upsertRecipe, listVersions, previewCheckin, listAllRecipes } from '../services/assessment/recipeService';

/** Student function: read the recipe an activity uses (the ID is an activity, WP8 part B). */
export const recipeRouter = asyncRouter();
recipeRouter.get('/:moduleId', getActivityRecipe);

/** Admin function: the authoring surface, author/admin roles. */
export const recipeAuthoringRouter = asyncRouter();
recipeAuthoringRouter.get( '/',                           requireRole(['author']), listAllRecipes);
recipeAuthoringRouter.post('/',                           requireRole(['author']), upsertRecipe);
recipeAuthoringRouter.post('/:moduleId/preview-checkin',  requireRole(['author']), previewCheckin);
recipeAuthoringRouter.get( '/:moduleId',                  requireRole(['author','instructor','researcher']), getRecipe);
recipeAuthoringRouter.get( '/:moduleId/list',             requireRole(['author']), listVersions);
