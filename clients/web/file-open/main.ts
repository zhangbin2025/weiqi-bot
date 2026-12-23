import { getKvKit } from '../../../application/skill/kv/KvKit';
import { MiniAppStore } from '../../../application/mini-app/MiniAppStore';
import { FileOpenPage } from '../../../presentation/adapters/web/pages/file-open/FileOpenPage';
const root = document.getElementById('app');
if (!root) throw new Error('文件分发页面根节点不存在');
async function start(): Promise<void> {
  try { const kv = getKvKit(); await new FileOpenPage(root, new MiniAppStore(kv.service)).init(); }
  catch (error) { root.textContent = error instanceof Error ? error.message : String(error); }
}
void start();
