import { migrate } from './db.js';
import { HttpError, checkOrigin, json, type Ctx } from './http.js';
import { changePassword, deleteAccount, me, signIn, signOut, signUp } from './auth.js';
import { sync } from './sync.js';
import { deleteUser, listUsers, recentEvents, setDisabled, stats } from './admin.js';

type Handler = (ctx: Ctx, req: Request, ...params: string[]) => Promise<Response>;

const ROUTES: [method: string, path: RegExp, handler: Handler][] = [
  ['GET', /^health$/, async (ctx) => {
    await ctx.db.query('SELECT 1');
    return json({ ok: true, db: true });
  }],
  ['GET', /^auth\/me$/, me],
  ['POST', /^auth\/signup$/, signUp],
  ['POST', /^auth\/signin$/, signIn],
  ['POST', /^auth\/signout$/, signOut],
  ['POST', /^auth\/password$/, changePassword],
  ['POST', /^auth\/delete$/, deleteAccount],
  ['POST', /^sync$/, sync],
  ['GET', /^admin\/stats$/, stats],
  ['GET', /^admin\/users$/, listUsers],
  ['POST', /^admin\/users\/([\w-]{1,64})$/, setDisabled],
  ['DELETE', /^admin\/users\/([\w-]{1,64})$/, deleteUser],
  ['GET', /^admin\/events$/, recentEvents],
];

/** The route below /api/, from the path or, after a rewrite, from ?path=. */
export function routeOf(req: Request): string {
  const url = new URL(req.url);
  const fromQuery = url.searchParams.get('path');
  let p = url.pathname.replace(/^\/api\/?/, '');
  if ((p === '' || p === 'index') && fromQuery) p = fromQuery;
  return p.replace(/^\/+|\/+$/g, '');
}

export async function handle(req: Request, ctx: Ctx): Promise<Response> {
  const route = routeOf(req);
  try {
    checkOrigin(req);
    const matches = ROUTES.filter(([, re]) => re.test(route));
    if (!matches.length) return json({ error: 'Not found' }, 404);
    const hit = matches.find(([m]) => m === req.method);
    if (!hit) return json({ error: 'Method not allowed' }, 405, { allow: matches.map(([m]) => m).join(', ') });
    await migrate(ctx.db);
    const params = route.match(hit[1])!.slice(1);
    return await hit[2](ctx, req, ...params);
  } catch (e) {
    if (e instanceof HttpError) return json({ error: e.message }, e.status);
    console.error('api error', route, e);
    return json({ error: 'Something went wrong on the server. Please try again.' }, 500);
  }
}
