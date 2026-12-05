import { spawn } from 'node:child_process';

const port = process.argv[2] || '4318';
const demo = spawn(process.execPath, ['server.mjs'], {
  stdio: 'inherit',
  env: {...process.env, RELAY_DEMO:'1', PORT:port, BASE_URL:'http://localhost:'+port, HOST:'127.0.0.1',
    DATA_DIR:'./data/demo', GOOGLE_CLIENT_ID:'', GOOGLE_CLIENT_SECRET:'',
    LINE_CLIENT_ID:'', LINE_CLIENT_SECRET:'', WORKSPACE_ACCESS_CODE:''}
});
demo.on('exit', code => { process.exitCode = code ?? 1; });
for (const signal of ['SIGINT','SIGTERM']) process.on(signal, () => demo.kill(signal));
