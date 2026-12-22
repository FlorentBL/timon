/**
 * Files attached to a Kanban card (`attachments.ts`): list, upload, serve,
 * delete — for a task (`/api/tasks/:id/attachments`) and for an idea of the
 * TO DO notebook (`/api/project-todo/:id/attachments`), same rules.
 *
 * Every route states its authentication: 401 without an identity, 403 without
 * the Kanban permission (`kanban:write` to change, `kanban:read` or
 * `kanban:write` to read), then 404 when the card is not the viewer's — the
 * same answer as for a card that does not exist, so an id reveals nothing.
 * Staging an idea's files also asks for a mission's own token.
 */
import type { Request, Response, Router } from 'express';
import { z } from 'zod';
import { auditRequest } from '../../users/audit-actor.js';
import { rejectIfDenied, rejectUnlessAny, requestHasPermission, requireAuth, viewerFromRequest } from '../../users/identity.js';
import { scopedDb } from '../../users/scoped-db.js';
import { dbApi, type ProjectTodoRow, type TaskRow } from '../../db.js';
import { missionProjectOf } from '../../users/mission-shares.js';
import { missionComesFromTask } from '../../mission-tasks.js';
import {
  AttachmentError, AttachmentIdSchema, AttachmentUploadSchema, attachmentHeaders, attachmentStream,
  deleteTaskAttachment, deleteTodoAttachment, getTaskAttachment, getTodoAttachment, listTodoAttachments,
  publicTaskAttachment, publicTodoAttachment, saveTaskAttachment, saveTodoAttachment, stageTodoAttachments,
  taskAttachmentsWithInherited, TaskIdSchema, TodoIdParamSchema, type StoredAttachment,
} from '../../attachments.js';
import { apiError } from '../../api-error.js';
// The notebook's tile shows the count: tell the client the idea moved.
import { publishTodoChanged } from './todo-api.js';
import { agentProject, rejectCrossProject } from './project-fence.js';
import { rejectProjectRole, rejectTaskProjectRole } from './project-role.js';

const READ_PERMISSIONS = ['kanban:read', 'kanban:write'] as const;

const TaskParams = z.object({ id: TaskIdSchema });
const TodoParams = z.object({ id: TodoIdParamSchema });
const AttachmentParams = z.object({ attachmentId: AttachmentIdSchema });

/** Auth, permission, then the task as the viewer sees it. Answers every
 *  refusal itself; returns the task when the request may go on. */
function visibleTask(req: Request, res: Response, access: 'read' | 'write'): TaskRow | null {
  if (!requireAuth(req, res)) return null;
  if (access === 'write' ? rejectIfDenied(req, res, 'kanban:write') : rejectUnlessAny(req, res, READ_PERMISSIONS)) return null;
  const params = TaskParams.safeParse({ id: req.params.id });
  if (!params.success) { res.status(400).json(apiError('task_invalid', 'Invalid task identifier.')); return null; }
  const task = scopedDb(viewerFromRequest(req)).getTask(params.data.id);
  if (!task) { res.status(404).json(apiError('task_not_found', 'Task not found.')); return null; }
  if (access === 'write' && rejectCrossProject(req, res, task)) return null;
  if (access === 'write' && rejectTaskProjectRole(req, res, task, 'edit')) return null;
  return task;
}

/** Same gate for an idea, read through the viewer's scope. */
function visibleTodo(req: Request, res: Response, access: 'read' | 'write'): ProjectTodoRow | null {
  if (!requireAuth(req, res)) return null;
  if (access === 'write' ? rejectIfDenied(req, res, 'kanban:write') : rejectUnlessAny(req, res, READ_PERMISSIONS)) return null;
  const params = TodoParams.safeParse({ id: req.params.id });
  if (!params.success) { res.status(400).json(apiError('invalid_id', 'invalid id')); return null; }
  const todo = scopedDb(viewerFromRequest(req)).getProjectTodo(params.data.id);
  if (!todo) { res.status(404).json(apiError('todo_not_found', 'project-todo item not found')); return null; }
  if (access === 'write' && rejectProjectRole(req, res, todo.project, 'edit')) return null;
  return todo;
}

/** A conversation that runs a series of its own: it plans beyond one project. A task mission
 *  never counts, though creating one task is enough to open a series. */
function pilotsSeries(missionId: string): boolean {
  if (missionComesFromTask(missionId)) return false;
  const seriesId = dbApi.seriesIdForMission(missionId);
  return seriesId !== null && (dbApi.seriesPilotMission(seriesId) ?? seriesId) === missionId;
}

/**
 * The mission the request's own token is bound to, when it may stage this
 * idea's files: an idea of the project it works for; any idea its account sees
 * when it is a conversation piloting a series or has no project, if that account
 * holds `kanban:read` itself. Answers every refusal. The `X-TIMON-Mission` header is
 * what the caller says, not what it is: only the token counts.
 */
function stagingMission(req: Request, res: Response, todo: ProjectTodoRow): string | null {
  const missionId = req.auth?.kind === 'api-token' ? req.auth.missionId : null;
  const mission = missionId ? scopedDb(viewerFromRequest(req)).getMission(missionId) : undefined;
  if (!mission) {
    res.status(403).json(apiError('mission_token_required', 'Only a mission may stage the files of an idea.'));
    return null;
  }
  const project = missionProjectOf(mission) ?? agentProject(mission.agent_name);
  if (project && todo.project === project) return mission.id;
  if ((!project || pilotsSeries(mission.id)) && requestHasPermission(req, 'kanban:read')) return mission.id;
  auditRequest(req, 'authz.denied', `todo:${todo.id}:stage`);
  res.status(403).json(apiError('todo_other_project', 'This mission may only open the files of ideas of its own project.'));
  return null;
}

function attachmentParams(req: Request, res: Response): string | null {
  const params = AttachmentParams.safeParse({ attachmentId: req.params.attachmentId });
  if (!params.success) { res.status(400).json(apiError('attachment_invalid', 'Invalid attachment identifier.')); return null; }
  return params.data.attachmentId;
}

function refuse(res: Response, err: unknown): void {
  if (err instanceof AttachmentError) { res.status(err.status).json({ error: err.message, code: err.code }); return; }
  console.warn(`[attachments] ${(err as Error).message}`);
  res.status(500).json(apiError('attachment_write_failed', 'The file could not be stored. Please try again.'));
}

function serve(req: Request, res: Response, found: StoredAttachment | null): void {
  if (!found) { res.status(404).json(apiError('attachment_not_found', 'Attachment not found.')); return; }
  const download = req.query.download === '1';
  res.set(attachmentHeaders(found, download));
  const stream = attachmentStream(found);
  stream.on('error', () => { if (!res.headersSent) res.status(404).end(); else res.destroy(); });
  stream.pipe(res);
}

function uploadBody(req: Request, res: Response): z.infer<typeof AttachmentUploadSchema> | null {
  const body = AttachmentUploadSchema.safeParse(req.body ?? {});
  if (!body.success) {
    res.status(400).json(apiError('attachment_invalid', 'Expected { name, data } with data in base64.'));
    return null;
  }
  return body.data;
}

export function registerAttachmentRoutes(app: Router): void {
  app.get('/api/tasks/:id/attachments', (req, res) => {
    const task = visibleTask(req, res, 'read');
    if (!task) return;
    res.json({ attachments: taskAttachmentsWithInherited(task).map(publicTaskAttachment) });
  });

  app.post('/api/tasks/:id/attachments', (req, res) => {
    const id = visibleTask(req, res, 'write')?.id;
    if (!id) return;
    const body = uploadBody(req, res);
    if (!body) return;
    try {
      const saved = saveTaskAttachment(id, body);
      auditRequest(req, 'task.attachment_add', `${id} ${saved.id}`);
      res.status(201).json({ attachment: publicTaskAttachment(saved) });
    } catch (err) {
      refuse(res, err);
    }
  });

  app.get('/api/tasks/:id/attachments/:attachmentId', (req, res) => {
    const id = visibleTask(req, res, 'read')?.id;
    if (!id) return;
    const attachmentId = attachmentParams(req, res);
    if (!attachmentId) return;
    serve(req, res, getTaskAttachment(id, attachmentId));
  });

  app.delete('/api/tasks/:id/attachments/:attachmentId', (req, res) => {
    const id = visibleTask(req, res, 'write')?.id;
    if (!id) return;
    const attachmentId = attachmentParams(req, res);
    if (!attachmentId) return;
    if (!deleteTaskAttachment(id, attachmentId)) {
      res.status(404).json(apiError('attachment_not_found', 'Attachment not found.'));
      return;
    }
    auditRequest(req, 'task.attachment_delete', `${id} ${attachmentId}`);
    res.json({ ok: true });
  });
  app.get('/api/project-todo/:id/attachments', (req, res) => {
    const todo = visibleTodo(req, res, 'read');
    if (!todo) return;
    res.json({ attachments: listTodoAttachments(todo.id).map(publicTodoAttachment) });
  });

  app.post('/api/project-todo/:id/attachments', (req, res) => {
    const todo = visibleTodo(req, res, 'write');
    if (!todo) return;
    const id = todo.id;
    const body = uploadBody(req, res);
    if (!body) return;
    try {
      const saved = saveTodoAttachment(id, body);
      auditRequest(req, 'todo.attachment_add', `${id} ${saved.id}`);
      publishTodoChanged(todo);
      res.status(201).json({ attachment: publicTodoAttachment(saved) });
    } catch (err) {
      refuse(res, err);
    }
  });

  // A POST, not an option of the GET: it writes into the mission's own folder.
  app.post('/api/project-todo/:id/attachments/stage', (req, res) => {
    const todo = visibleTodo(req, res, 'read');
    if (!todo) return;
    const missionId = stagingMission(req, res, todo);
    if (!missionId) return;
    try {
      const staged = new Map(stageTodoAttachments(todo.id, missionId).map((a) => [a.id, a.path]));
      auditRequest(req, 'todo.attachment_stage', `${todo.id} mission:${missionId} files:${staged.size}`);
      // The one route that answers a path: it is a copy the calling mission alone is meant to read.
      res.json({
        attachments: listTodoAttachments(todo.id).map((a) => {
          const path = staged.get(a.id);
          return path ? { ...publicTodoAttachment(a), path } : publicTodoAttachment(a);
        }),
      });
    } catch (err) {
      refuse(res, err);
    }
  });

  app.get('/api/project-todo/:id/attachments/:attachmentId', (req, res) => {
    const id = visibleTodo(req, res, 'read')?.id;
    if (!id) return;
    const attachmentId = attachmentParams(req, res);
    if (!attachmentId) return;
    serve(req, res, getTodoAttachment(id, attachmentId));
  });

  app.delete('/api/project-todo/:id/attachments/:attachmentId', (req, res) => {
    const todo = visibleTodo(req, res, 'write');
    if (!todo) return;
    const id = todo.id;
    const attachmentId = attachmentParams(req, res);
    if (!attachmentId) return;
    if (!deleteTodoAttachment(id, attachmentId)) {
      res.status(404).json(apiError('attachment_not_found', 'Attachment not found.'));
      return;
    }
    auditRequest(req, 'todo.attachment_delete', `${id} ${attachmentId}`);
    publishTodoChanged(todo);
    res.json({ ok: true });
  });
}
