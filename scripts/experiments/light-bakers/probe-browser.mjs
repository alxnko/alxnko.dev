import { chromium } from '@playwright/test';
import http from 'node:http';
const server = http.createServer((req,res)=>{res.writeHead(200,{'content-type':'text/html'});res.end('<!doctype html><canvas id=c></canvas>');});
await new Promise(r=>server.listen(0,'127.0.0.1',r));
const url = 'http://127.0.0.1:'+server.address().port+'/';
const exe = process.env.CHROME ?? chromium.executablePath();
const cfgs = [
  {name:'webgpu-swiftshader', args:['--headless=new','--no-sandbox','--enable-unsafe-webgpu','--enable-features=Vulkan,WebGPU','--use-vulkan=swiftshader','--enable-unsafe-swiftshader','--ignore-gpu-blocklist']},
  {name:'webgpu-vulkan', args:['--headless=new','--no-sandbox','--enable-unsafe-webgpu','--enable-features=Vulkan,WebGPU','--use-angle=vulkan','--use-vulkan=native','--ignore-gpu-blocklist','--disable-vulkan-surface']},
  {name:'webgpu-angle-vulkan', args:['--headless=new','--no-sandbox','--enable-unsafe-webgpu','--enable-features=WebGPU','--use-angle=vulkan','--ignore-gpu-blocklist','--disable-vulkan-surface','--enable-gpu-rasterization']},
];
for (const cfg of cfgs) {
  const browser = await chromium.launch({ executablePath: exe, args: cfg.args });
  const page = await browser.newPage();
  await page.goto(url);
  const out = await page.evaluate(async () => {
    const res = { secure: isSecureContext, gpu: !!navigator.gpu, adapter: null };
    if (navigator.gpu) {
      try {
        const a = await navigator.gpu.requestAdapter();
        res.adapter = a ? { vendor:a.info?.vendor, arch:a.info?.architecture, device:a.info?.device, desc:a.info?.description } : null;
        if (a) { const d = await a.requestDevice(); res.device = !!d; d.destroy(); }
      } catch (e) { res.gpuErr = String(e); }
    }
    const gl = document.getElementById('c').getContext('webgl2');
    if (gl) { res.webgl2 = true; const ext = gl.getExtension('WEBGL_debug_renderer_info'); res.renderer = ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER); res.extFloat = !!gl.getExtension('EXT_color_buffer_float'); }
    return res;
  });
  console.log(cfg.name, JSON.stringify(out));
  await browser.close();
}
server.close();
