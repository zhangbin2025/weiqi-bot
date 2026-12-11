import type { SkillRecipe } from '../../../../../../application/skill/SkillTypes';
import {
  skillPluginResourceIds, type SkillPluginInstaller, type SkillPluginPlan,
} from '../../../../../../services/skill-catalog/SkillCatalogService';
import { openSkillPluginConfirmDialog } from './SkillPluginConfirmDialog';

export interface SkillPluginInstallCoordinatorDeps {
  getInstaller(): SkillPluginInstaller | undefined;
  createAction(label: string, onClick: () => void, extraClass?: string): HTMLButtonElement;
  setFlash(flash: { text: string; error: boolean }): void;
  refreshOperatorRegistry(): Promise<void>;
  refreshPluginPanel(): Promise<void>;
  isPluginPanelOpen(): boolean;
}

export interface SkillPluginInstallGate {
  proceed: boolean;
  note?: string;
}

/**
 * 技能安装前的依赖插件闸门。
 * 先只读 plan，再由用户确认，最后 apply；任何阻断或失败都禁止继续安装技能。
 */
export async function confirmSkillPluginInstall(
  recipe: SkillRecipe,
  deps: SkillPluginInstallCoordinatorDeps,
): Promise<SkillPluginInstallGate> {
  const abort: SkillPluginInstallGate = { proceed: false };
  const proceed: SkillPluginInstallGate = { proceed: true };
  const installer = deps.getInstaller();
  if (installer === undefined) {
    const resourceIds = skillPluginResourceIds(recipe);
    if (resourceIds.length > 0) {
      deps.setFlash({
        text: `插件系统未就绪，技能依赖 ${resourceIds.join('、')}，已放弃安装。`,
        error: true,
      });
      return abort;
    }
    return proceed;
  }

  let plan: SkillPluginPlan;
  try {
    plan = await installer.plan(recipe);
  } catch (error) {
    deps.setFlash({
      text: `检查依赖插件失败：${error instanceof Error ? error.message : String(error)}，已放弃安装技能。`,
      error: true,
    });
    return abort;
  }
  if (plan.blockers.length > 0) {
    deps.setFlash({
      text: `依赖插件无法自动安装：${plan.blockers.join('；')}。已放弃安装技能。`,
      error: true,
    });
    return abort;
  }
  if (plan.actions.length === 0) return proceed;

  const confirmed = await openSkillPluginConfirmDialog(
    recipe.name,
    plan.actions,
    (label, onClick, extraClass) => deps.createAction(label, onClick, extraClass),
  );
  if (!confirmed) {
    deps.setFlash({ text: '已放弃安装技能，未安装 / 启用任何插件。', error: false });
    return abort;
  }

  let result: Awaited<ReturnType<SkillPluginInstaller['apply']>>;
  try {
    result = await installer.apply(plan);
  } catch (error) {
    deps.setFlash({
      text: `安装依赖插件失败：${error instanceof Error ? error.message : String(error)}，已放弃安装技能。`,
      error: true,
    });
    return abort;
  }
  if (result.enabled.length > 0) await deps.refreshOperatorRegistry();
  if (!result.ok) {
    deps.setFlash({ text: `${result.message} 已放弃安装技能。`, error: true });
    return abort;
  }
  if (deps.isPluginPanelOpen()) await deps.refreshPluginPanel();
  return { proceed: true, note: result.message };
}
