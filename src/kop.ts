// Minimal client for the Rise of Castles KOP web store API
// (endpoints taken from browser HAR captures).

export const BASE_URL = 'https://rise-of-castles.store.koppay.net';
const SITE_ID = 29;
const PROJECT_ID = 17;
const MERCHANT_ID = 8;

export const USER_AGENT =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

// Response `code` values observed from the API.
const CODE_OK = 1;
const CODE_NO_GIFTS_AVAILABLE = 10000; // calendar already claimed today
const CODE_NEED_PASSWORD = 70009; // login: password missing or wrong

interface ApiResponse<T> {
  code: number;
  data: T;
  message: string;
  timestamp: number;
}

/** 7-day calendar day status (from the calendar details). */
export const CalendarDay = { NotYet: 0, Available: 1, Claimed: 2 } as const;

/** Points-store task status: 0 = not done, 1 = ready to claim, 2 = claimed. */
export const TaskStatus = { NotDone: 0, Claimable: 1, Claimed: 2 } as const;

export interface PointsTask {
  task_type: string; // Checkin | Browse | Buy | TotalRecharge
  task_id: number;
  status: number;
  points_num: number;
  player_task_id: number;
  config: string;
}

export class KopApiError extends Error {
  constructor(
    readonly path: string,
    readonly code: number,
    apiMessage: string,
  ) {
    super(`${path} returned code ${code}: ${apiMessage || '(no message)'}`);
  }
}

export class KopClient {
  private token?: string;

  constructor(readonly playerId: string) {}

  /** The `Bearer …` token, available after login(). */
  get bearer(): string {
    if (!this.token) throw new Error('Not logged in');
    return this.token;
  }

  private async request<T>(method: 'GET' | 'POST', path: string, body?: unknown) {
    const headers: Record<string, string> = {
      accept: 'application/json, text/plain, */*',
      'user-agent': USER_AGENT,
      origin: BASE_URL,
      referer: `${BASE_URL}/en`,
    };
    if (body !== undefined) headers['content-type'] = 'application/json';
    if (this.token) headers.authorization = this.token;

    const res = await fetch(BASE_URL + path, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(30_000),
    });
    if (!res.ok) throw new Error(`${method} ${path} failed: HTTP ${res.status}`);
    return { res, json: (await res.json()) as ApiResponse<T> };
  }

  private async call<T>(method: 'GET' | 'POST', path: string, body?: unknown): Promise<T> {
    const { json } = await this.request<T>(method, path, body);
    if (json.code !== CODE_OK) throw new KopApiError(path, json.code, json.message);
    return json.data;
  }

  /**
   * Logs in the same way the store website does and returns the player's in-game nickname:
   * player lookup → access check → login → load customer profile.
   * Mirroring the site keeps the traffic looking normal and surfaces store access blocks clearly.
   */
  async login(password: string, country: string): Promise<string> {
    const id = encodeURIComponent(this.playerId);
    await this.call('GET', `/api/v2/store/player-profile/${PROJECT_ID}/${id}`);
    const access = await this.call<{ block_code: number; min_level: number; min_days: number }>(
      'GET',
      `/api/v2/store/access-check?site_id=${SITE_ID}&player_id=${id}`,
    );
    if (access?.block_code) {
      throw new Error(
        `Store access blocked (code ${access.block_code}); the store requires level ${access.min_level}+ and ${access.min_days}+ days`,
      );
    }
    const nickname = await this.loginRequest(password, country);
    await this.call('GET', '/api/v2/store/customer/info');
    return nickname;
  }

  private async loginRequest(password: string, country: string): Promise<string> {
    const path = '/api/v2/store/login/player';
    const { res, json } = await this.request<{ user?: { nickname?: string } }>('POST', path, {
      site_id: SITE_ID,
      player_id: this.playerId,
      password,
      country,
    });
    if (json.code === CODE_NEED_PASSWORD) throw new Error('Login failed: wrong or missing password');
    if (json.code !== CODE_OK) throw new KopApiError(path, json.code, json.message);

    // The JWT is returned in the `authorization` response header, not the body.
    const auth = res.headers.get('authorization');
    if (!auth) throw new Error('Login succeeded but no authorization header was returned');
    this.token = auth.startsWith('Bearer ') ? auth : `Bearer ${auth}`;
    return json.data?.user?.nickname ?? '';
  }

  /** Claims today's 7-day login calendar reward. The server picks the day itself. */
  async claimCalendar(): Promise<'claimed' | 'already-claimed' | 'ip-limit'> {
    const path = '/api/v2/store/sale/biz/add/checkin/create';
    const { json } = await this.request('POST', path, {
      merchantId: MERCHANT_ID,
      project_id: PROJECT_ID,
      site_id: SITE_ID,
      from_preview_mode: false,
      language: 'en',
      mode: 'live',
    });
    if (json.code === CODE_OK) return 'claimed';
    // Code 10000 is used for two different things; only the message tells them apart:
    //   "no gifts available"                    → already claimed today (or the day hasn't opened)
    //   "Your IP has reached the sign-in limit!" → the store caps calendar claims per IP per day
    if (json.code === CODE_NO_GIFTS_AVAILABLE) return /\bIP\b.*limit/i.test(json.message) ? 'ip-limit' : 'already-claimed';
    throw new KopApiError(path, json.code, json.message);
  }

  /**
   * The 7-day calendar state, as loaded by the store's calendar page before claiming.
   * Returns each day's status: 2 = claimed, 1 = available to claim now, 0 = not yet.
   */
  async calendarDays(): Promise<number[]> {
    const data = await this.call<{ activity_gifts_list?: { status: number }[] }>(
      'GET',
      `/api/v2/store/sale/biz/get/checkin/details?project_id=${PROJECT_ID}&player_id=${encodeURIComponent(this.playerId)}`,
    );
    return (data?.activity_gifts_list ?? []).map((d) => d.status);
  }

  async taskList(): Promise<PointsTask[]> {
    const data = await this.call<{ list: PointsTask[] }>(
      'GET',
      `/api/v2/store/points-store/task-list?project_id=${PROJECT_ID}&merchant_id=${MERCHANT_ID}`,
    );
    return data.list;
  }

  /** Claims a points task and returns the new points balance. */
  async receivePoints(playerTaskId: number): Promise<number> {
    const data = await this.call<{ balance: number }>(
      'POST',
      '/api/v2/store/points-store/receive-points',
      { player_task_id: playerTaskId },
    );
    return data.balance;
  }

  async pointsBalance(): Promise<number> {
    const data = await this.call<{ balance: number }>('GET', '/api/v2/store/points-store/account-info');
    return data.balance;
  }
}
