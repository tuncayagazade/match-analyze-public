FROM node:20-alpine

WORKDIR /app

COPY package.json package-lock.json tsconfig.base.json ./
COPY apps/worker/package.json apps/worker/package.json
COPY packages/config/package.json packages/config/package.json
COPY packages/contracts/package.json packages/contracts/package.json
COPY packages/db/package.json packages/db/package.json

RUN npm ci

COPY apps/worker apps/worker
COPY packages packages

RUN npm run db:generate --workspace @match-analyze/db
RUN npm run build --workspace @match-analyze/worker

CMD ["npm", "run", "dev", "--workspace", "@match-analyze/worker"]
