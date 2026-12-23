import { handle, type Env } from './app.ts';

export default {
  fetch(request: Request, env: Env): Promise<Response> {
    return handle(request, env);
  }
};
