// benchmark.mjs
import { Worker } from 'node:worker_threads';
import { randomUUID } from 'node:crypto';

// === Static config from your provided values ===
const MONGODB_URI = "mongodb+srv://utkarshdubeybsv:lvHf4zzjKfekBRqB@onlinejudgecluster.dd4fhzp.mongodb.net/?retryWrites=true&w=majority&appName=OnlineJudgeCluster";
const DB_NAME = "cp_bench";
const COLL = "runs";
const PORT = 4000;             // not used here, but defined
const JWT_SECRET = "supersecretkey"; // not used here
const ADMIN_SECRET = "joe_mamma";    // not used here

// === Benchmark runtime config ===
const MODE = (process.env.MODE || "sequential").toLowerCase(); // "sequential" | "parallel"
const WORKERS = parseInt(process.env.WORKERS || "1", 10);
const TASKS = parseInt(process.env.TASKS || "40", 10);
const LOOPS = parseInt(process.env.LOOPS || "25000000", 10); // tune for ~5–10s baseline
const RUN_ID = process.env.RUN_ID || randomUUID();

// === CPU-heavy task (simulates per-job load) ===
function heavy(i, loops) {
  let s = 0 >>> 0;
  for (let k = 0; k < loops; k++) {
    s = (s + ((k ^ i) & 7)) >>> 0;
  }
  return s;
}

// === Atlas logging helper ===
async function logToAtlas(doc) {
  const { MongoClient } = await import('mongodb');
  const client = new MongoClient(MONGODB_URI);
  try {
    await client.connect();
    await client.db(DB_NAME).collection(COLL).insertOne(doc);
    console.log("✅ Logged to Atlas:", DB_NAME, COLL);
  } catch (e) {
    console.error("❌ Atlas insert failed:", e.message);
  } finally {
    await client.close();
  }
}

// === Sequential mode ===
async function runSequential() {
  const t0 = Date.now();
  let acc = 0;
  for (let i = 0; i < TASKS; i++) acc ^= heavy(i, LOOPS);
  return { elapsedMs: Date.now() - t0, acc };
}

// === Parallel mode ===
function runParallel() {
  return new Promise((resolve, reject) => {
    const W = Math.max(1, WORKERS);
    let nextTask = 0, active = 0;
    let acc = 0;
    const t0 = Date.now();

    function spawn(i) {
      active++;
      const code = `
        const { parentPort, workerData } = require('node:worker_threads');
        function heavy(i, loops) {
          let s = 0 >>> 0;
          for (let k = 0; k < loops; k++) {
            s = (s + ((k ^ i) & 7)) >>> 0;
          }
          return s;
        }
        parentPort.postMessage(heavy(workerData.i, workerData.loops));
      `;
      const w = new Worker(code, { eval: true, workerData: { i, loops: LOOPS } });
      w.once('message', res => { acc ^= res; });
      w.once('error', reject);
      w.once('exit', (code) => {
        active--;
        if (code !== 0) return reject(new Error('Worker exit ' + code));
        pump();
      });
    }

    function pump() {
      while (active < W && nextTask < TASKS) {
        spawn(nextTask++);
      }
      if (active === 0 && nextTask === TASKS) {
        resolve({ elapsedMs: Date.now() - t0, acc });
      }
    }
    pump();
  });
}

// === Main ===
(async () => {
  const meta = { runId: RUN_ID, mode: MODE, workers: WORKERS, tasks: TASKS, loops: LOOPS, when: new Date() };
  console.log("Config:", meta);

  const { elapsedMs, acc } = MODE === 'parallel'
    ? await runParallel()
    : await runSequential();

  const doc = { ...meta, elapsedMs, acc };
  console.log(`Result: elapsedMs=${elapsedMs}, acc=${acc}`);

  await logToAtlas(doc);
})();
