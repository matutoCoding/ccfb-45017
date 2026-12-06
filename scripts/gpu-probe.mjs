import { create, globals } from 'webgpu';
Object.assign(globalThis, globals);

const gpu = create([]);
const adapter = await gpu.requestAdapter();
console.log('adapter info:', JSON.stringify(adapter?.info ?? {}, null, 2));
const device = await adapter.requestDevice();
console.log('device features:', [...device.features].join(','));
console.log('limits maxStorageBufferBindingSize', device.limits.maxStorageBufferBindingSize);

const cases = [
  ['rgba16f-store', `@group(0) @binding(0) var t: texture_storage_2d<rgba16float, write>;
@compute @workgroup_size(1) fn m(){ textureStore(t, vec2i(0,0), vec4f(1.0,0.0,0.0,1.0)); }`],
  ['r32f-store', `@group(0) @binding(0) var t: texture_storage_2d<r32float, write>;
@compute @workgroup_size(1) fn m(){ textureStore(t, vec2i(0,0), vec4f(1.0,0.0,0.0,1.0)); }`],
  ['rgba8unorm-store', `@group(0) @binding(0) var t: texture_storage_2d<rgba8unorm, write>;
@compute @workgroup_size(1) fn m(){ textureStore(t, vec2i(0,0), vec4f(1.0,0.0,0.0,1.0)); }`],
  ['storage-buffer', `@group(0) @binding(0) var<storage, read_write> b: array<f32>;
@compute @workgroup_size(1) fn m(){ b[0] = 1.0; }`],
];
for (const [name, code] of cases) {
  try {
    const mod = device.createShaderModule({ code });
    const info = await mod.getCompilationInfo();
    const errs = info.messages.filter((m) => m.type === 'error');
    console.log(name, errs.length ? 'FAIL: ' + errs.map((e) => e.message).join(' | ') : 'OK');
  } catch (e) {
    console.log(name, 'THROW', String(e).slice(0, 300));
  }
}
device.destroy();
process.exit(0);
