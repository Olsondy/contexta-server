ARG NODE_IMAGE

# The developer machine compiles the tagged source with scripts/release/create-source-release.sh;
# build-release.sh unpacks that verified build asset into .prebuilt/. This file only assembles
# the runtime image, so the 4GB release host never runs `next build`.
FROM ${NODE_IMAGE} AS deps

ENV PNPM_HOME=/pnpm
ENV PATH=/pnpm:${PATH}
WORKDIR /app

ARG NPM_REGISTRY=https://registry.npmmirror.com
ENV COREPACK_NPM_REGISTRY=${NPM_REGISTRY}

RUN corepack enable \
  && corepack prepare pnpm@10.18.0 --activate

RUN pnpm config set registry "${NPM_REGISTRY}"

# Native modules such as sharp come from this Linux install, never from the build asset.
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY patches ./patches
RUN pnpm install --prod --frozen-lockfile --ignore-scripts

FROM ${NODE_IMAGE} AS runtime

ENV NODE_ENV=production
ENV HOSTNAME=0.0.0.0
ENV PORT=3100
WORKDIR /app

COPY --chown=node:node .prebuilt/.next/standalone ./
COPY --chown=node:node .prebuilt/dist ./dist
COPY --chown=node:node drizzle ./drizzle
COPY --from=deps --chown=node:node /app/node_modules ./node_modules
COPY --chown=node:node package.json ./package.json
COPY --chown=node:node THIRD_PARTY_NOTICES.md pnpm-workspace.yaml ./
COPY --chown=node:node patches ./patches

RUN if find /app \( -type f -o -type l \) \( -name '.env' -o -name '.env.*' \) -print -quit | grep -q .; then \
      echo 'Refusing to finalize an image containing an environment file' >&2; \
      exit 1; \
    fi

RUN install -d -o node -g node /app/.local/content-migration

USER node
EXPOSE 3100

HEALTHCHECK --interval=15s --timeout=5s --start-period=20s --retries=4 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:3100/health/ready').then(r=>{if(!r.ok)process.exit(1)}).catch(()=>process.exit(1))"]

CMD ["node", "server.js"]
