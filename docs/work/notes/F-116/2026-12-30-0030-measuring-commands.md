F-116-T03, commands for the measuring night. Checked against `omlx serve --help` (0.8.7), the options `evals/speed-benchmark.mjs` reads and `gauntlet.mjs model-plan`; none was run with a model. Quiet Mac, one model at a time, from a NERV checkout with `npm ci` done.

**1. The Ollama models, one method for all.** The last such run (2026-11-25) covered only gemma4:12b and gemma4:26b. The script loads, measures and unloads one model after the other: time to load, prompt reading speed, writing speed, memory.

```sh
node evals/speed-benchmark.mjs --execute --repeat=3 \
  --models=inkling-2-mini:26b-a5b-nvfp4,qwen3-coder:30b,gemma4:26b,gemma4:12b,muse-glimmer-1.5:30b \
  --out="$HOME/.local/state/nerv-evals/speed-$(date +%Y%m%d-%H%M%S).json"
```

The script stops at a model that is not installed or fails, and then writes no report: before Ollama is updated, leave out `muse-glimmer-1.5:30b` (not on the disk: Ollama 0.40.19 refuses it and asks for 0.40.25). Add `inkling-2-mini:26b-a5b-dflash2-nvfp4` once it is on the disk (F-246-T01; it asks for 0.40.22). Basis for the time: on 2026-11-25 the two Gemma models took 2 min 11 s together; the others were never measured this way.

**2. The four code files Qwen4 needs.** Its tokenizer is Python code in the model's repository, which the download left out on purpose. oMLX 0.8.7 loads such code without asking when its sha256 is one it has pinned, and the four files' hashes at this revision are all pinned there (read from the page and compared on 2026-12-30, not kept, not run). Without them oMLX is not expected to load the model. After a yes to that code:

```sh
cd ~/.omlx/models/Qwen4-35B-A3B-oQ4e-mtp
for f in tokenization_qwen4 encoding_qwen4 processing_qwen4 qwen4_detector; do
  curl -fSLO "https://huggingface.co/mlx-community/Qwen4-35B-A3B-oQ4e-mtp/resolve/d1223e32c3fcd2bcd984824c7ec2f5d7bd55921e/$f.py"
done
shasum -a 256 *.py
# ce4252e2cbc736892abbb28b20270c3aa72246c42699367d926de1128e6eaa18  tokenization_qwen4.py
# 65b904c1196040fce39387469b9c94a80d005a031eef441fdcdc282f2ee50ad7  encoding_qwen4.py
# 8dc71255f89c3011b1b5ff58fc273b924c758a7cc08b80655a319d41b582bef8  processing_qwen4.py
# c2d6667ed07497bda43030ad7e5b971d5248dd36a1e95f85fa2d80c8f42c3e05  qwen4_detector.py
```

**3. oMLX, in its own terminal; Ctrl-C ends it.** The settings file turns on "SSD N-gram Offload": 12.8 GB of the 35.2 GB stay on the SSD and 22.4 GB in memory (the model page's figures). So most of this model is in memory, not on the SSD. oMLX can also keep the experts on the SSD (`moe_expert_offload_enabled`), slower: a second run if 22.4 GB is too much beside macOS. Settings go in a new folder, so nothing stays in `~/.omlx` but the model.

```sh
umask 077; run_dir=$(mktemp -d "$HOME/.local/state/nerv-evals/omlx-XXXXXX"); mkdir "$run_dir/base"; echo "$run_dir"
echo '{"version":4,"models":{"Qwen4-35B-A3B-oQ4e-mtp":{"qwen4_ple_ssd_offload":true}}}' > "$run_dir/base/model_settings.json"
omlx serve --model-dir ~/.omlx/models --base-path "$run_dir/base" --host 127.0.0.1 --port 8000 \
  --no-hf-cache --no-cache --headless --memory-guard safe
```

**4. SSD reads and memory during the run**, each in its own terminal: `iostat -d -w 1 disk0` and `vm_stat 1`. The Mac's responsiveness is what the person at it sees; write it down.

**5. Speed of Qwen4: not possible yet.** `evals/speed-benchmark.mjs` speaks only Ollama's own API (`/api/tags`, `/api/chat`, `/api/ps`); oMLX has none of these. A small part of this step, about 1.5 h, not built: an option for an OpenAI-compatible server that sends the same prompts to `/v1/chat/completions` and reads oMLX's own `model_load_duration`, `prompt_eval_duration` and `generation_duration`, with a failing test first. Until then there is no command for this line.

**6. Gauntlet score of Qwen4**, with oMLX running. The first command reads all files once to hash them and writes the profile; the second runs ten cases, at most 5 minutes by its limits.

```sh
node -e '
const {createHash}=require("crypto"),fs=require("fs"),[dir,out]=process.argv.slice(1),sha=b=>createHash("sha256").update(b).digest("hex");
(async()=>{const artifacts=[];for(const f of fs.readdirSync(dir).filter(f=>/\.(safetensors|json|model|py)$/.test(f)).sort()){const h=createHash("sha256");for await(const p of fs.createReadStream(dir+"/"+f))h.update(p);artifacts.push({path:dir+"/"+f,sha256:h.digest("hex")})}
const base=JSON.parse(fs.readFileSync("evals/gauntlet/profiles/gemma4-26b.json"));
fs.writeFileSync(out,JSON.stringify({...base,id:"qwen4-35b-a3b-oq4e-omlx-8192",model:"Qwen4-35B-A3B-oQ4e-mtp",quantization:"oQ4e",endpoint:"http://127.0.0.1:8000",backend:"mlx-lm",runtimeManifest:{version:"omlx 0.8.7",modelDigest:sha(JSON.stringify(artifacts.map(a=>a.sha256))),context:8192,artifacts,serverFingerprint:null,supportsThinking:true}},null,2)+"\n",{mode:0o600,flag:"wx"})})()' \
  "$HOME/.omlx/models/Qwen4-35B-A3B-oQ4e-mtp" "$HOME/.nerv-private/profile-qwen4-35b-omlx.json"
npm run gauntlet:model-run -- --pack=neutral-smoke --profile="$HOME/.nerv-private/profile-qwen4-35b-omlx.json" \
  --execute --allow-models --fresh --out="$HOME/.nerv-private/reports/f116-t03-qwen4-smoke.json"
```

Gauntlet's `mlx-lm` adapter was never tried against oMLX. It hashes the 35 GB again inside the first case's 120 s; if that case times out, the hashing is the first thing to look at.
