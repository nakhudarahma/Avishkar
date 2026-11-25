import { vi } from 'vitest';

export interface QueryContext {
  table: string;
  op: 'select' | 'insert' | 'update' | 'upsert' | 'delete';
  filters: Array<{ kind: string; col?: string; val: unknown }>;
  payload?: unknown;
  orderArgs?: Array<{ col: string; opts?: unknown }>;
  rangeArgs?: [number, number];
  limitCount?: number;
  singleMode?: 'single' | 'maybeSingle';
}

export interface QueryResult<T = unknown> {
  data: T;
  error: unknown | null;
  count?: number | null;
}

export type TableHandler = (ctx: QueryContext) => QueryResult | Promise<QueryResult>;
export type RpcHandler = (args: Record<string, unknown>) => QueryResult | Promise<QueryResult>;

export interface RecordedCalls {
  from: QueryContext[];
  rpcs: Array<{ fn: string; args: Record<string, unknown> }>;
  signOuts: Array<{ jwt: string }>;
  userUpdates: Array<{ userId: string; attrs: Record<string, unknown> }>;
  authLogins: Array<{ instance: number; email: string }>;
  signedUrls: Array<{ bucket: string; path: string; expiresIn: number }>;
  uploads: Array<{ bucket: string; path: string }>;
}

export function createSupabaseStub() {
  const tableHandlers = new Map<string, TableHandler[]>();
  const defaultTableHandler = new Map<string, TableHandler>();
  const rpcHandlers = new Map<string, RpcHandler>();

  const calls: RecordedCalls = {
    from: [],
    rpcs: [],
    signOuts: [],
    userUpdates: [],
    authLogins: [],
    signedUrls: [],
    uploads: [],
  };

  let authUserResolver: (token: string) => Promise<{ data: { user: { id: string; email?: string } | null }; error: unknown | null }> =
    async () => ({ data: { user: null }, error: { message: 'Invalid JWT' } });

  let loginHandler: (
    creds: { email: string; password: string },
    instanceId: number,
  ) => Promise<{
    data: { session: Record<string, unknown> | null; user: { id: string; email: string } | null };
    error: unknown | null;
  }> = async ({ email }) => ({
    data: {
      session: { access_token: 'tok-1', refresh_token: 'ref-1', expires_at: 9999999999 },
      user: { id: 'user-1', email },
    },
    error: null,
  });

  let idTokenHandler: (creds: {
    provider: string;
    token: string;
  }) => Promise<{
    data: { session: Record<string, unknown> | null; user: { id: string; email?: string } | null };
    error: unknown | null;
  }> = async () => ({
    data: { session: null, user: null },
    error: { message: 'Provider not configured' },
  });

  let createUserHandler: (attrs: {
    email?: string;
    user_metadata?: Record<string, unknown>;
  }) => Promise<{ data: { user: { id: string; email?: string } | null }; error: unknown | null }> =
    async ({ email }) => ({
      data: { user: { id: 'google-user-1', email } },
      error: null,
    });

  let getUserByIdHandler: (userId: string) => Promise<{
    data: { user: { id: string; email?: string; user_metadata?: Record<string, unknown> } | null };
    error: unknown | null;
  }> = async (userId) => ({
    data: { user: { id: userId, user_metadata: {} } },
    error: null,
  });

  let updateUserByIdHandler: (
    userId: string,
    attrs: Record<string, unknown>,
  ) => Promise<{
    data: { user: { id: string; user_metadata?: Record<string, unknown> } | null };
    error: unknown | null;
  }> = async (userId, attrs) => ({
    data: {
      user: {
        id: userId,
        user_metadata: (attrs.user_metadata as Record<string, unknown> | undefined) ?? {},
      },
    },
    error: null,
  });

  let generateLinkHandler: (params: {
    type: string;
    email: string;
  }) => Promise<{
    data: { properties: { hashed_token?: string } | null; user: { id: string; email?: string } | null };
    error: unknown | null;
  }> = async ({ email }) => ({
    data: {
      properties: { hashed_token: 'magic-hash-1' },
      user: { id: 'google-user-1', email },
    },
    error: null,
  });

  let verifyOtpHandler: (params: {
    token_hash?: string;
    type: string;
  }) => Promise<{
    data: { session: Record<string, unknown> | null; user: { id: string; email?: string } | null };
    error: unknown | null;
  }> = async () => ({
    data: {
      session: { access_token: 'google-jwt-1', refresh_token: 'google-ref-1', expires_at: 9999999999 },
      user: { id: 'google-user-1', email: 'citizen@gmail.com' },
    },
    error: null,
  });

  let nextAuthInstance = 0;

  function queueTable(table: string, handler: TableHandler) {
    const arr = tableHandlers.get(table) ?? [];
    arr.push(handler);
    tableHandlers.set(table, arr);
  }

  function onTable(table: string, handler: TableHandler) {
    defaultTableHandler.set(table, handler);
  }

  function onRpc(fn: string, handler: RpcHandler) {
    rpcHandlers.set(fn, handler);
  }

  function setAuthUserResolver(
    fn: (token: string) => Promise<{ data: { user: { id: string; email?: string } | null }; error: unknown | null }>,
  ) {
    authUserResolver = fn;
  }

  function setLoginHandler(
    fn: typeof loginHandler,
  ) {
    loginHandler = fn;
  }

  function setIdTokenHandler(fn: typeof idTokenHandler) {
    idTokenHandler = fn;
  }

  function setCreateUserHandler(fn: typeof createUserHandler) {
    createUserHandler = fn;
  }

  function setGetUserByIdHandler(fn: typeof getUserByIdHandler) {
    getUserByIdHandler = fn;
  }

  function setUpdateUserByIdHandler(fn: typeof updateUserByIdHandler) {
    updateUserByIdHandler = fn;
  }

  function setGenerateLinkHandler(fn: typeof generateLinkHandler) {
    generateLinkHandler = fn;
  }

  function setVerifyOtpHandler(fn: typeof verifyOtpHandler) {
    verifyOtpHandler = fn;
  }

  function reset() {
    tableHandlers.clear();
    defaultTableHandler.clear();
    rpcHandlers.clear();
    calls.from.length = 0;
    calls.rpcs.length = 0;
    calls.signOuts.length = 0;
    calls.userUpdates.length = 0;
    calls.authLogins.length = 0;
    calls.signedUrls.length = 0;
    calls.uploads.length = 0;
    nextAuthInstance = 0;
    idTokenHandler = async () => ({
      data: { session: null, user: null },
      error: { message: 'Provider not configured' },
    });
    createUserHandler = async ({ email }) => ({
      data: { user: { id: 'google-user-1', email } },
      error: null,
    });
    getUserByIdHandler = async (userId) => ({
      data: { user: { id: userId, user_metadata: {} } },
      error: null,
    });
    updateUserByIdHandler = async (userId, attrs) => ({
      data: {
        user: {
          id: userId,
          user_metadata: (attrs.user_metadata as Record<string, unknown> | undefined) ?? {},
        },
      },
      error: null,
    });
    generateLinkHandler = async ({ email }) => ({
      data: {
        properties: { hashed_token: 'magic-hash-1' },
        user: { id: 'google-user-1', email },
      },
      error: null,
    });
    verifyOtpHandler = async () => ({
      data: {
        session: { access_token: 'google-jwt-1', refresh_token: 'google-ref-1', expires_at: 9999999999 },
        user: { id: 'google-user-1', email: 'citizen@gmail.com' },
      },
      error: null,
    });
  }

  async function resolveQuery(ctx: QueryContext): Promise<QueryResult> {
    calls.from.push({ ...ctx, filters: [...ctx.filters] });
    const queued = tableHandlers.get(ctx.table);
    if (queued && queued.length > 0) {
      const fn = queued.shift()!;
      return fn(ctx);
    }
    const def = defaultTableHandler.get(ctx.table);
    if (def) return def(ctx);
    return {
      data: ctx.singleMode ? null : [],
      error: null,
      count: 0,
    };
  }

  function makeBuilder(table: string) {
    const ctx: QueryContext = {
      table,
      op: 'select',
      filters: [],
    };

    const builder: Record<string, unknown> = {
      select(_cols?: string, _opts?: unknown) {
        return builder;
      },
      insert(payload: unknown) {
        ctx.op = 'insert';
        ctx.payload = payload;
        return builder;
      },
      update(payload: unknown) {
        ctx.op = 'update';
        ctx.payload = payload;
        return builder;
      },
      upsert(payload: unknown) {
        ctx.op = 'upsert';
        ctx.payload = payload;
        return builder;
      },
      delete() {
        ctx.op = 'delete';
        return builder;
      },
      eq(col: string, val: unknown) {
        ctx.filters.push({ kind: 'eq', col, val });
        return builder;
      },
      neq(col: string, val: unknown) {
        ctx.filters.push({ kind: 'neq', col, val });
        return builder;
      },
      in(col: string, val: unknown) {
        ctx.filters.push({ kind: 'in', col, val });
        return builder;
      },
      gte(col: string, val: unknown) {
        ctx.filters.push({ kind: 'gte', col, val });
        return builder;
      },
      gt(col: string, val: unknown) {
        ctx.filters.push({ kind: 'gt', col, val });
        return builder;
      },
      lte(col: string, val: unknown) {
        ctx.filters.push({ kind: 'lte', col, val });
        return builder;
      },
      lt(col: string, val: unknown) {
        ctx.filters.push({ kind: 'lt', col, val });
        return builder;
      },
      or(expr: string) {
        ctx.filters.push({ kind: 'or', val: expr });
        return builder;
      },
      ilike(col: string, val: unknown) {
        ctx.filters.push({ kind: 'ilike', col, val });
        return builder;
      },
      is(col: string, val: unknown) {
        ctx.filters.push({ kind: 'is', col, val });
        return builder;
      },
      not(col: string, op: string, val: unknown) {
        ctx.filters.push({ kind: `not:${op}`, col, val });
        return builder;
      },
      order(col: string, opts?: unknown) {
        (ctx.orderArgs ??= []).push({ col, opts });
        return builder;
      },
      range(from: number, to: number) {
        ctx.rangeArgs = [from, to];
        return builder;
      },
      limit(n: number) {
        ctx.limitCount = n;
        return builder;
      },
      single() {
        ctx.singleMode = 'single';
        return resolveQuery(ctx);
      },
      maybeSingle() {
        ctx.singleMode = 'maybeSingle';
        return resolveQuery(ctx);
      },
      then(onFulfilled: (v: QueryResult) => unknown, onRejected?: (r: unknown) => unknown) {
        return resolveQuery(ctx).then(onFulfilled, onRejected);
      },
    };

    return builder;
  }

  const admin = {
    from: (table: string) => makeBuilder(table),
    rpc: vi.fn(async (fn: string, args: Record<string, unknown> = {}) => {
      calls.rpcs.push({ fn, args });
      const handler = rpcHandlers.get(fn);
      if (handler) return handler(args);
      return { data: null, error: null };
    }),
    auth: {
      getUser: vi.fn(async (token: string) => authUserResolver(token)),
      admin: {
        signOut: vi.fn(async (jwt: string) => {
          calls.signOuts.push({ jwt });
          return { data: {}, error: null };
        }),
        createUser: vi.fn(async (attrs: { email?: string; user_metadata?: Record<string, unknown> }) =>
          createUserHandler(attrs),
        ),
        getUserById: vi.fn(async (userId: string) => getUserByIdHandler(userId)),
        updateUserById: vi.fn(async (userId: string, attrs: Record<string, unknown>) => {
          calls.userUpdates.push({ userId, attrs });
          return updateUserByIdHandler(userId, attrs);
        }),
        generateLink: vi.fn(async (params: { type: string; email: string }) =>
          generateLinkHandler(params),
        ),
      },
    },
    storage: {
      from: (bucket: string) => ({
        upload: vi.fn(async (path: string) => {
          calls.uploads.push({ bucket, path });
          return { data: { path }, error: null };
        }),
        createSignedUrl: vi.fn(async (path: string, expiresIn: number) => {
          calls.signedUrls.push({ bucket, path, expiresIn });
          return { data: { signedUrl: `https://signed.example/${bucket}/${path}` }, error: null };
        }),
        remove: vi.fn(async () => ({ data: [], error: null })),
      }),
    },
  };

  function createAuthClient() {
    const instanceId = ++nextAuthInstance;
    return {
      instanceId,
      auth: {
        signInWithPassword: vi.fn(async (creds: { email: string; password: string }) => {
          calls.authLogins.push({ instance: instanceId, email: creds.email });
          return loginHandler(creds, instanceId);
        }),
        signInWithIdToken: vi.fn(async (creds: { provider: string; token: string }) =>
          idTokenHandler(creds),
        ),
        verifyOtp: vi.fn(async (params: { token_hash?: string; type: string }) =>
          verifyOtpHandler(params),
        ),
        signUp: vi.fn(async () => ({ data: { user: { id: 'new-user' }, session: null }, error: null })),
        refreshSession: vi.fn(async () => ({ data: { session: null }, error: { message: 'expired' } })),
        resetPasswordForEmail: vi.fn(async () => ({ data: {}, error: null })),
        getUser: vi.fn(async () => ({ data: { user: null }, error: null })),
      },
    };
  }

  function clientForToken(_token: string) {
    return admin;
  }

  return {
    admin,
    createAuthClient,
    clientForToken,
    calls,
    queueTable,
    onTable,
    onRpc,
    setAuthUserResolver,
    setLoginHandler,
    setIdTokenHandler,
    setCreateUserHandler,
    setGetUserByIdHandler,
    setUpdateUserByIdHandler,
    setGenerateLinkHandler,
    setVerifyOtpHandler,
    reset,
  };
}

export function getEqFilter(ctx: QueryContext, col: string): unknown {
  return ctx.filters.find((f) => f.kind === 'eq' && f.col === col)?.val;
}

export const supabaseStub = createSupabaseStub();
