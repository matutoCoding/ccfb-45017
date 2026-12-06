// 临时冒烟测试：Node 侧 Dawn WebGPU 能否创建设备并编译 WGSL
import { create, globals } from 'webgpu';
Object.assign(globalThis, globals);

const gpu = create([]);
console.log('gpu created:', typeof gpu.requestAdapter);
const adapter = await gpu.requestAdapter();
console.log('adapter:', adapter ? 'yes' : 'no', JSON.stringify(adapter?.info ?? {}));
const device = await adapter.requestDevice();
console.log('device ok, limits maxDimension2D=', device.limits.maxTextureDimension2D);

const code = `
@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) gid: vec3u) {
  var x: f32 = f32(gid.x) * 0.5;
}`;
const mod = device.createShaderModule({ code });
const info = await mod.getCompilationInfo();
const msgs = info.messages.map((m) => `${m.type} L${m.lineNum}: ${m.message}`);
console.log('compile messages:', msgs.length ? '\n' + msgs.join('\n') : 'NONE (compiled OK)');
device.destroy();
console.log('SMOKE OK');
process.exit(0);
