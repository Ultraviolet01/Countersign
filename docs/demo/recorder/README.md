# Demo video recorder

How `../countersign-demo.mp4` was made: a Playwright script drives the real web app against a local API with the demo bank, and an injected overlay adds the cursor, click rings, captions, chapter cards and progress bar. The result is then compressed with ffmpeg.

```bash
# from the repo root
cd web && VITE_API_URL=http://localhost:8791 npm run build && npx vite preview --port 5191 &
bash docs/demo/recorder/restart.sh                # API on :8791, demo bank, hosted agent every ~7 s
NODE_PATH=$(npm root -g) node docs/demo/recorder/demo.js     # writes vid/*.webm
NODE_PATH=$(npm root -g) node docs/demo/recorder/phone.js    # writes phone/*.webm
```

Needs Node 22, Playwright with Chromium, and ffmpeg. Restart the API between runs: the demo company is created through the app itself.
