import { AppError } from '../../errors/app-error.js';
import { canChangeVisibility, canEdit, canSee, MAX_VIEWS_PER_SCOPE, toQueryString, type ViewActor } from './saved-view.js';
import { SavedViewRepository } from './saved-view.repository.js';

type Params = Record<string, string | number | boolean | Array<string | number | boolean>>;
type Row = NonNullable<Awaited<ReturnType<SavedViewRepository['findVisible']>>>;

export class SavedViewService {
  constructor(private readonly repository: SavedViewRepository = new SavedViewRepository()) {}

  private shape(row: Row, actor: ViewActor) {
    const params = row.params as Params;
    return {
      id: row.id, name: row.name, area: row.area, visibility: row.visibility, params, query: toQueryString(params),
      isMine: row.ownerUserId === actor.userId, canEdit: canEdit(actor, row), canChangeVisibility: canChangeVisibility(actor, row),
      createdAt: row.createdAt, updatedAt: row.updatedAt,
    };
  }

  async list(storeId: string, actor: ViewActor, area?: string) {
    const rows = await this.repository.listVisible(storeId, actor.userId, area);
    return { views: rows.map((r) => this.shape(r, actor)) };
  }

  async get(storeId: string, actor: ViewActor, id: string) {
    return this.shape(await this.visible(storeId, actor, id), actor);
  }

  async create(storeId: string, actor: ViewActor, input: { name: string; area: string; visibility: 'PERSONAL' | 'TEAM'; params: Params }) {
    if ((await this.repository.countScope(storeId, actor.userId, input.visibility)) >= MAX_VIEWS_PER_SCOPE) {
      throw new AppError(`You can keep at most ${MAX_VIEWS_PER_SCOPE} ${input.visibility.toLowerCase()} views. Delete one first.`, 409, 'SAVED_VIEW_LIMIT');
    }
    await this.assertNameFree(storeId, actor, input.visibility, input.area, input.name);
    return this.shape(await this.repository.create({ storeId, ownerUserId: actor.userId, ...input }), actor);
  }

  async update(storeId: string, actor: ViewActor, id: string, input: { name?: string; params?: Params; visibility?: 'PERSONAL' | 'TEAM' }) {
    const row = await this.visible(storeId, actor, id);
    if (!canEdit(actor, row)) throw new AppError('Only the creator or an owner/admin can change this view', 403, 'SAVED_VIEW_FORBIDDEN');
    if (input.visibility !== undefined && input.visibility !== row.visibility && !canChangeVisibility(actor, row)) {
      throw new AppError('Only the person who made a view can change who sees it', 403, 'SAVED_VIEW_FORBIDDEN');
    }
    const visibility = input.visibility ?? row.visibility;
    if (visibility !== row.visibility && (await this.repository.countScope(storeId, actor.userId, visibility)) >= MAX_VIEWS_PER_SCOPE) {
      throw new AppError(`You can keep at most ${MAX_VIEWS_PER_SCOPE} ${visibility.toLowerCase()} views. Delete one first.`, 409, 'SAVED_VIEW_LIMIT');
    }
    if (input.name !== undefined || visibility !== row.visibility) {
      await this.assertNameFree(storeId, { ...actor, userId: row.ownerUserId }, visibility, row.area, input.name ?? row.name, id);
    }
    return this.shape(await this.repository.update(id, input), actor);
  }

  async remove(storeId: string, actor: ViewActor, id: string) {
    const row = await this.visible(storeId, actor, id);
    if (!canEdit(actor, row)) throw new AppError('Only the creator or an owner/admin can delete this view', 403, 'SAVED_VIEW_FORBIDDEN');
    await this.repository.delete(id);
    return { deleted: true };
  }

  private async visible(storeId: string, actor: ViewActor, id: string): Promise<Row> {
    const row = await this.repository.findVisible(storeId, actor.userId, id);
    // Someone else's personal view is reported as missing, not as forbidden, so it is not revealed.
    if (!row || !canSee(actor, row)) throw new AppError('Saved view not found', 404, 'SAVED_VIEW_NOT_FOUND');
    return row;
  }

  private async assertNameFree(storeId: string, actor: ViewActor, visibility: 'PERSONAL' | 'TEAM', area: string, name: string, exceptId?: string) {
    if ((await this.repository.nameTaken(storeId, actor.userId, visibility, area, name, exceptId)) > 0) {
      throw new AppError('A view with this name already exists here. Choose another name.', 409, 'SAVED_VIEW_NAME_TAKEN');
    }
  }
}

export const savedViewService = new SavedViewService();
