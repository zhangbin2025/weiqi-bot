export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);

    // 处理 APK 下载
    if (url.pathname === '/apk' || url.pathname === '/weiqi-app.apk') {
      const object = await env.APK_BUCKET.get('weiqi-app.apk');
      if (!object) {
        return new Response('APK not found', { status: 404 });
      }
      return new Response(object.body, {
        headers: {
          'Content-Type': 'application/vnd.android.package-archive',
          'Content-Disposition': 'attachment; filename="weiqi-app.apk"'
        }
      });
    }

    // APK 信息 API
    if (url.pathname === '/api/apk/info') {
      const object = await env.APK_BUCKET.get('weiqi-app.apk');
      if (!object) {
        return Response.json({ error: 'APK not found' }, { status: 404 });
      }
      return Response.json({ size: object.size, uploaded: object.uploaded, etag: object.etag });
    }

    // 处理 Windows 包下载
    if (url.pathname === '/win' || url.pathname === '/WeiqiBot-win.zip') {
      const object = await env.APK_BUCKET.get('WeiqiBot-win.zip');
      if (!object) {
        return new Response('Windows package not found', { status: 404 });
      }
      return new Response(object.body, {
        headers: {
          'Content-Type': 'application/zip',
          'Content-Disposition': 'attachment; filename="WeiqiBot-win.zip"'
        }
      });
    }

    // Windows 包信息 API
    if (url.pathname === '/api/win/info') {
      const object = await env.APK_BUCKET.get('WeiqiBot-win.zip');
      if (!object) {
        return Response.json({ error: 'Windows package not found' }, { status: 404 });
      }
      return Response.json({ size: object.size, uploaded: object.uploaded, etag: object.etag });
    }

    // 处理模型文件下载
    if (url.pathname.startsWith('/models/')) {
      const key = url.pathname.slice(1);
      const object = await env.APK_BUCKET.get(key);
      if (!object) {
        return new Response('Model not found', { status: 404 });
      }
      return new Response(object.body, {
        headers: {
          'Content-Type': 'application/gzip',
          'Content-Disposition': 'attachment; filename="' + key.split('/').pop() + '"'
        }
      });
    }

    // 模型列表 API
    if (url.pathname === '/api/models') {
      const listed = await env.APK_BUCKET.list({ prefix: 'models/' });
      const models = listed.objects.map(obj => ({ key: obj.key, size: obj.size, uploaded: obj.uploaded, etag: obj.etag }));
      return Response.json({ models });
    }

    // 未匹配路径必须真 404，避免客户端把兜底响应缓存成有效资源。
    return new Response('Not Found', { status: 404 });
  }
};
