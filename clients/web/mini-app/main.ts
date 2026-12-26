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
      { initializeChatPagePrompts },
      { WebBootstrap },
      { createGameDeps },
      { MiniAppPuzzleService },
      { GitHubToolKitProvider },
      { MiniAppExplainerService },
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
      import('../../../presentation/adapters/web/pages/assistant/chat-page/ChatPagePromptInitializer'),
      import('../shared/Bootstrap'),
      import('../shared/deps/game'),
      import('../../../application/mini-app/MiniAppPuzzleService'),
      import('../../../infrastructure/github/GitHubToolKitProvider'),
      import('../../../application/mini-app/MiniAppExplainerService'),
    ]);

    installTokenUsageRecorder();
    await initializeChatPagePrompts();
    // 小程序网络请求与 LLM 共用同一代理解析结果（纯 Web 覆盖值 / 原生本地代理）。
    const proxyResolution = resolveProxyUrl();
    installLLMProxy(proxyResolution);
    const proxyUrl = await proxyResolution;

    const { gateway, webTools } = initializeChatPageNetwork(undefined, proxyUrl);
    const kv = getKvKit();
    const githubToolKitProvider = new GitHubToolKitProvider(kv.service);
    const explainerService = new MiniAppExplainerService();
    let puzzleService: InstanceType<typeof MiniAppPuzzleService> | undefined;
    if (new URLSearchParams(window.location.search).get('id') === 'ai-say-problem') {
      const gameRoot = document.createElement('div');
      gameRoot.id = 'mini-app-game-bootstrap-root';
      gameRoot.style.cssText = 'display:none';
      document.body.append(gameRoot);
      try {
        const gameContext = await WebBootstrap.init({ containerId: gameRoot.id, proxyUrl });
        const { gameService } = await createGameDeps(gameContext);
        puzzleService = new MiniAppPuzzleService(gameService);
      } catch (error) {
        console.warn('初始化围棋题库能力失败', error);
      } finally {
        gameRoot.remove();
      }
    }
    const skillRuntime = await createChatPageSkillRuntime({
      kvKit: kv,
      webTools,
      capturePrimitives: [],
      getOperatorNames: () => [],
    });
    const operatorRuntime = await initializeChatPageOperatorRegistry({
      holder: { item: undefined },
      primitives: [...createBasicPrimitives(webTools)],
      hostOperators: [
        ...createHostWorkflowOperators(),
        ...kv.outputWorkflowOperators,
      ],
    });
    const page = new MiniAppPage(
      root, new MiniAppStore(kv.service), gateway, kv, webTools,
      skillRuntime.skillDeps, operatorRuntime.registry, puzzleService, githubToolKitProvider, explainerService,
    );
    await page.init();
    root.dataset['startup'] = 'ready';
  } catch (error) {
    showStartupError(error);
  }
}

void start();
