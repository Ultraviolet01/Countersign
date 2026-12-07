FROM node:22-slim
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm install --no-save tsx@4 && npm cache clean --force
COPY src ./src
COPY tsconfig.json ./
ENV NODE_ENV=production NPM_CONFIG_UPDATE_NOTIFIER=false
# Run as the image's unprivileged "node" user, not root.
USER node
EXPOSE 8787
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||8787)+'/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
# The API by default. The agent and the demo seed run from the same image:
#   docker run ... countersign npx tsx src/agent/main.ts
#   docker run ... countersign npx tsx src/demo/seed.ts --api http://... --token ...
CMD ["npx", "tsx", "src/main.ts"]
