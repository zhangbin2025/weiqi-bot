const root = document.getElementById('app');

if (!root) {
  throw new Error('Mini App 页面根节点不存在');
}

root.dataset['startup'] = 'started';
root.textContent = '正在初始化小程序运行器……';

function showStartupError(error: unknown): void {
  const message = error instanceof Error ? error.message : String(error);
  root.dataset['startup'] = 'failed';
  root.className = 'mini-app-error';
  root.replaceChildren();
  const title = document.createElement('strong');
  title.textContent = '小程序运行器启动失败';
  const detail = document.createElement('p');
  detail.textContent = message;
  detail.style.whiteSpace = 'pre-wrap';
  detail.style.overflowWrap = 'anywhere';
  root.append(title, detail);
}

async function start(): Promise<void> {
  try {
    // 使用动态导入：静态依赖图中的模块加载/解析失败也必须进入可见错误处理，
    // 不能让页面永远停留在 index.html 的初始加载文案。
    const [
      { getKvKit },
      { MiniAppStore },
      { MiniAppPage },
      { initializeChatPageNetwork },
      { installLLMProxy },
      { installTokenUsageRecorder },
      { resolveProxyUrl },
      { createChatPageSkillRuntime },
      { initializeChatPageOperatorRegistry },
      { createBasicPrimitives },
      { createHostWorkflowOperators },
      { createWorkflowStorageOperators },
      { initializeChatPagePrompts },
    ] = await Promise.all([
      import('../../../application/skill/kv/KvKit'),
      import('../../../application/mini-app/MiniAppStore'),
      import('../../../presentation/adapters/web/pages/mini-app/MiniAppPage'),
      import('../../../presentation/adapters/web/pages/assistant/chat-page/ChatPageNetworkInitializer'),
      import('../../../infrastructure/llm/LLMProxyUrl'),
      import('../../../infrastructure/token/installTokenUsageRecorder'),
      import('../shared/resolveProxyUrl'),
      import('../../../presentation/adapters/web/pages/assistant/chat-page/ChatPageSkillRuntimeInitializer'),
      import('../../../presentation/adapters/web/pages/assistant/chat-page/ChatPageOperatorRegistryInitializer'),
      import('../../../application/skill/primitives/BasicPrimitives'),
      import('../../../application/plugin/HostWorkflowOperators'),
      import('../../../application/plugin/WorkflowStorageOperators'),
      import('../../../presentation/adapters/web/pages/assistant/chat-page/ChatPagePromptInitializer'),
    ]);

    installTokenUsageRecorder();
    await initializeChatPagePrompts();
    // 小程序网络请求与 LLM 共用同一代理解析结果（纯 Web 覆盖值 / 原生本地代理）。
    const proxyResolution = resolveProxyUrl();
    installLLMProxy(proxyResolution);
    const proxyUrl = await proxyResolution;

    const { gateway, webTools, captureDeps, capturePrimitives } = initializeChatPageNetwork(undefined, proxyUrl);
    const kv = getKvKit();
    const skillRuntime = await createChatPageSkillRuntime({
      kvKit: kv,
      webTools,
      capturePrimitives,
      getOperatorNames: () => [],
    });
    const operatorRuntime = await initializeChatPageOperatorRegistry({
      holder: { item: undefined },
      primitives: [...createBasicPrimitives(webTools), ...capturePrimitives],
      hostOperators: [
        ...createHostWorkflowOperators(),
        ...createWorkflowStorageOperators(kv.service),
        ...kv.outputWorkflowOperators,
      ],
    });
    const page = new MiniAppPage(
      root, new MiniAppStore(kv.service), gateway, kv, webTools,
      skillRuntime.skillDeps, operatorRuntime.registry, captureDeps,
    );
    await page.init();
    root.dataset['startup'] = 'ready';
  } catch (error) {
    showStartupError(error);
  }
}

void start();
