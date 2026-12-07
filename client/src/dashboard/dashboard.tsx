import { useEffect, useLayoutEffect, useRef, useState, type FormEvent, type KeyboardEvent, type PointerEvent } from 'react';
import { ArrowDownRight, ArrowUpRight, BarChart3, Globe2, MousePointer2, Search, ShieldCheck, LogOut, RefreshCw } from 'lucide-react';

type DataRow = Record<string, string | number>;
type SearchRow = { keys?: string[]; clicks: number; impressions: number; ctr: number; position: number };
type Analytics = { summary: DataRow; previous: DataRow; trend: DataRow[]; countries: DataRow[]; pages: DataRow[]; channels: DataRow[]; devices: DataRow[]; events: DataRow[] };
type SearchData = { summary: Partial<SearchRow>; previous: Partial<SearchRow>; queries: SearchRow[]; pages: SearchRow[]; countries: SearchRow[] };
type Result = { dates: { startDate: string; endDate: string }; generatedAt: string; analytics: { data?: Analytics; error?: string }; search: { data?: SearchData; error?: string } };

const number = (n: unknown) => Number(n || 0).toLocaleString('en-GB', { maximumFractionDigits: 1 });
const compact = (n: number) => n.toLocaleString('en-GB', { notation: n >= 10000 ? 'compact' : 'standard', maximumFractionDigits: 1 });
// GA4 dates arrive as YYYYMMDD; the period as YYYY-MM-DD. Both are calendar days, so format in UTC.
const toDate = (value: string) => new Date(`${value.length === 8 ? `${value.slice(0, 4)}-${value.slice(4, 6)}-${value.slice(6)}` : value}T00:00:00Z`);
const shortDate = (value: string) => toDate(value).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });
const longDate = (value: string) => toDate(value).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });

async function api(action: string, options?: RequestInit) {
  const response = await fetch(`/api/dashboard?action=${action}`, { credentials: 'same-origin', ...options });
  if (!response.headers.get('content-type')?.includes('application/json')) {
    throw new Error(`Dashboard service is unavailable (HTTP ${response.status}). Please check the deployment’s function logs.`);
  }
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || 'Request failed.');
  return data;
}

function Metric({ label, value, previous, suffix = '' }: { label: string; value: number; previous?: number; suffix?: string }) {
  const change = previous ? ((value - previous) / previous) * 100 : null;
  const Arrow = change !== null && change < 0 ? ArrowDownRight : ArrowUpRight;
  return (
    <article className="metric">
      <span className="metric-label">{label}</span>
      <strong>{number(value)}{suffix}</strong>
      {change === null
        ? <small className="metric-note">No previous-period baseline</small>
        : <small className="delta-row"><span className="delta"><Arrow size={13} aria-hidden="true" />{`${change >= 0 ? '+' : ''}${number(change)}%`}</span><em>vs previous period</em></small>}
    </article>
  );
}

function Table({ title, rows, label, metric, metricLabel }: { title: string; rows: DataRow[]; label: string; metric: string; metricLabel: string }) {
  const max = Math.max(1, ...rows.map(r => Number(r[metric])));
  const total = rows.reduce((sum, r) => sum + Number(r[metric] || 0), 0);
  return (
    <section className="panel">
      <h2>{title}</h2>
      <div className="table-head"><span>Name</span><span>{metricLabel} · % of list</span></div>
      {rows.length === 0 ? <p className="empty">No data reported for this period.</p> : rows.map((r, i) => {
        const value = Number(r[metric] || 0);
        return (
          <div className="data-row" key={i}>
            <div>
              <span title={String(r[label])}>{String(r[label] || '(not set)')}</span>
              <div className="bar"><i style={{ width: `${value / max * 100}%` }} /></div>
            </div>
            <b>{number(value)}<small>{total ? `${number(value / total * 100)}%` : ''}</small></b>
          </div>
        );
      })}
    </section>
  );
}

function SearchTable({ title, rows }: { title: string; rows: SearchRow[] }) {
  return (
    <section className="panel">
      <h2>{title}</h2>
      <div className="seo-scroll">
        <table>
          <thead><tr><th>Name</th><th>Clicks</th><th>Impressions</th><th>CTR</th><th>Position</th></tr></thead>
          <tbody>{rows.map((r, i) => (
            <tr key={i}>
              <td title={r.keys?.[0]}>{r.keys?.[0] || '—'}</td>
              <td>{number(r.clicks)}</td>
              <td>{number(r.impressions)}</td>
              <td>{number(r.ctr * 100)}%</td>
              <td><span className="position">{number(r.position)}</span></td>
            </tr>
          ))}</tbody>
        </table>
      </div>
      {!rows.length && <p className="empty">Search Console has no data yet for this period.</p>}
    </section>
  );
}

// Round the axis top up to a readable step so gridlines land on clean values.
function axisScale(max: number) {
  const rough = Math.max(1, max) / 4;
  const power = 10 ** Math.floor(Math.log10(rough));
  const step = [1, 2, 2.5, 5, 10].map(m => m * power).find(s => s >= rough) || rough;
  const top = Math.ceil(Math.max(1, max) / step) * step;
  return { top, ticks: Array.from({ length: Math.round(top / step) + 1 }, (_, i) => i * step) };
}

const TREND_METRICS = { activeUsers: 'Active users', screenPageViews: 'Page views' } as const;
type TrendMetric = keyof typeof TREND_METRICS;

function Trend({ rows, start, end }: { rows: DataRow[]; start: string; end: string }) {
  const [metric, setMetric] = useState<TrendMetric>('activeUsers');
  const [active, setActive] = useState<number | null>(null);
  const [width, setWidth] = useState(900);
  const frame = useRef<HTMLDivElement>(null);

  // Draw in real pixels so axis text keeps its size on every screen width.
  useLayoutEffect(() => {
    const el = frame.current;
    if (!el) return;
    const measure = () => setWidth(Math.max(280, Math.round(el.getBoundingClientRect().width)));
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const points: { date: string; value: number }[] = [];
  const indexed = new Map(rows.map(r => [String(r.date), r]));
  for (let date = new Date(`${start}T00:00:00Z`); date <= new Date(`${end}T00:00:00Z`); date.setUTCDate(date.getUTCDate() + 1)) {
    const key = date.toISOString().slice(0, 10).replaceAll('-', '');
    points.push({ date: key, value: Number(indexed.get(key)?.[metric] || 0) });
  }
  const narrow = width < 560;
  const height = narrow ? 210 : 260;
  const pad = { left: 46, right: 14, top: 16, bottom: 34 };
  const { top, ticks } = axisScale(Math.max(...points.map(p => p.value), 0));
  const plotW = width - pad.left - pad.right;
  const plotH = height - pad.top - pad.bottom;
  const x = (i: number) => pad.left + (points.length > 1 ? i / (points.length - 1) : 0.5) * plotW;
  const y = (v: number) => pad.top + (1 - v / top) * plotH;
  const line = points.map((p, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(p.value).toFixed(1)}`).join(' ');
  const area = points.length ? `${line} L${x(points.length - 1).toFixed(1)},${y(0)} L${x(0).toFixed(1)},${y(0)} Z` : '';
  const labelCount = Math.min(points.length, narrow ? 4 : 7);
  const labelIdx = [...new Set(Array.from({ length: labelCount }, (_, k) => Math.round(k * (points.length - 1) / Math.max(1, labelCount - 1))))];
  const showMarkers = points.length <= 14;
  // Daily active users overlap across days, so a sum would over-count people; show the daily average.
  const average = points.length ? points.reduce((s, p) => s + p.value, 0) / points.length : 0;
  const peak = points.reduce((best, p, i) => (p.value > points[best].value ? i : best), 0);

  function pick(event: PointerEvent<SVGSVGElement>) {
    const box = event.currentTarget.getBoundingClientRect();
    const rel = (event.clientX - box.left - pad.left) / plotW;
    setActive(Math.min(points.length - 1, Math.max(0, Math.round(rel * (points.length - 1)))));
  }
  function step(event: KeyboardEvent<SVGSVGElement>) {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    event.preventDefault();
    setActive(current => {
      const from = current ?? (event.key === 'ArrowLeft' ? points.length : -1);
      return Math.min(points.length - 1, Math.max(0, from + (event.key === 'ArrowLeft' ? -1 : 1)));
    });
  }
  // A tap leaves the reading open (touch pointers "leave" on lift); blur closes it.
  const hovered = active !== null ? points[active] : null;

  return (
    <section className="panel trend">
      <div className="panel-title">
        <div>
          <h2>Audience over time</h2>
          <p className="panel-sub">Daily average {number(Math.round(average))} · peak {points.length ? `${number(points[peak].value)} on ${shortDate(points[peak].date)}` : '—'}</p>
        </div>
        <div className="segmented" role="group" aria-label="Chart measure">
          {(Object.keys(TREND_METRICS) as TrendMetric[]).map(key => (
            <button key={key} type="button" aria-pressed={metric === key} className={metric === key ? 'on' : ''} onClick={() => setMetric(key)}>{TREND_METRICS[key]}</button>
          ))}
        </div>
      </div>
      <div className="chart-frame" ref={frame}>
        <svg width={width} height={height} role="img" aria-label={`Daily ${TREND_METRICS[metric].toLowerCase()}, ${shortDate(start)} to ${shortDate(end)}. Use the left and right arrow keys to read each day.`}
          tabIndex={0} onPointerMove={pick} onPointerDown={pick} onPointerLeave={event => { if (event.pointerType !== 'touch') setActive(null); }} onKeyDown={step} onBlur={() => setActive(null)}>
          <defs>
            <linearGradient id="trend-fill" x1="0" x2="0" y1="0" y2="1">
              <stop offset="0%" stopColor="#cd7e31" stopOpacity=".26" />
              <stop offset="100%" stopColor="#cd7e31" stopOpacity="0" />
            </linearGradient>
          </defs>
          {ticks.map(t => (
            <g key={t}>
              <line x1={pad.left} x2={width - pad.right} y1={y(t)} y2={y(t)} className={t === 0 ? 'baseline' : 'gridline'} />
              <text x={pad.left - 10} y={y(t)} className="tick" textAnchor="end" dominantBaseline="middle">{compact(t)}</text>
            </g>
          ))}
          {labelIdx.map(i => (
            <text key={i} x={x(i)} y={height - 10} className="tick" textAnchor={i === 0 ? 'start' : i === points.length - 1 ? 'end' : 'middle'}>{shortDate(points[i].date)}</text>
          ))}
          <path d={area} fill="url(#trend-fill)" />
          <path d={line} fill="none" stroke="#cd7e31" strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" />
          {showMarkers && points.map((p, i) => <circle key={i} cx={x(i)} cy={y(p.value)} r="4" className="marker" />)}
          {hovered && active !== null && (
            <g pointerEvents="none">
              <line x1={x(active)} x2={x(active)} y1={pad.top} y2={y(0)} className="crosshair" />
              <circle cx={x(active)} cy={y(hovered.value)} r="5" className="marker focus" />
            </g>
          )}
        </svg>
        {hovered && active !== null && (
          <div className="tooltip" role="status" style={{ left: Math.min(width - 150, Math.max(0, x(active) - 75)), top: Math.max(0, y(hovered.value) - 70) }}>
            <span>{longDate(hovered.date)}</span>
            <b>{number(hovered.value)}</b> {TREND_METRICS[metric].toLowerCase()}
          </div>
        )}
      </div>
      <details className="figures">
        <summary>Show daily figures</summary>
        <div className="seo-scroll">
          <table>
            <thead><tr><th>Date</th><th>{TREND_METRICS[metric]}</th></tr></thead>
            <tbody>{points.map(p => <tr key={p.date}><td>{longDate(p.date)}</td><td>{number(p.value)}</td></tr>)}</tbody>
          </table>
        </div>
      </details>
    </section>
  );
}

const Brand = ({ caption = true }: { caption?: boolean }) => (
  <div className="brand">
    <img src="/logo-transparent.png" alt="Desert Rose Gin" />
    {caption && <span>Business intelligence</span>}
  </div>
);

export function Dashboard() {
  const [session, setSession] = useState<boolean | null>(null);
  const [clientEnabled, setClientEnabled] = useState(false);
  const [mode, setMode] = useState('reviewer');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [days, setDays] = useState(28);
  const [tab, setTab] = useState('overview');
  const [result, setResult] = useState<Result | null>(null);
  const [refresh, setRefresh] = useState(0);
  useEffect(() => { api('session').then(data => { setSession(data.authenticated); setClientEnabled(data.clientEnabled); }).catch(e => { setError(e.message); setSession(false); }); }, []);
  useEffect(() => {
    if (!session) return;
    let active = true; setBusy(true); setError(''); setResult(null);
    api(`reports&days=${days}`).then(data => { if (active) setResult(data); }).catch(e => { if (active) setError(e.message); }).finally(() => { if (active) setBusy(false); });
    return () => { active = false; };
  }, [session, days, refresh]);
  async function signIn(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); const form = new FormData(event.currentTarget); setBusy(true); setError('');
    try { await api('login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ mode, email: form.get('email'), password: form.get('password') }) }); setSession(true); }
    catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  }

  if (session === null) return <main className="login"><p className="login-wait">Opening private dashboard…</p></main>;
  if (!session) return (
    <main className="login">
      <div className="login-card">
        <Brand caption={false} />
        <span className="eyebrow"><ShieldCheck size={14} /> Private workspace</span>
        <h1>A clearer view<br />of your audience.</h1>
        <p>Website performance and search insights, together.</p>
        <form onSubmit={signIn}>
          {clientEnabled && <label>Access<select value={mode} onChange={e => setMode(e.target.value)}><option value="reviewer">Private review</option><option value="customer">Customer</option></select></label>}
          {mode === 'customer' && <label>Email<input name="email" type="email" required autoComplete="username" /></label>}
          <label>{mode === 'reviewer' ? 'Review password' : 'Password'}<input name="password" type="password" required maxLength={256} autoComplete="current-password" /></label>
          {error && <p className="error" role="alert">{error}</p>}
          <button disabled={busy} className="primary">{busy ? 'Signing in…' : 'Enter dashboard'}<ArrowUpRight size={17} /></button>
        </form>
        <small>Access is controlled by the website administrator.</small>
      </div>
    </main>
  );

  const ga = result?.analytics.data; const seo = result?.search.data;
  const titles: Record<string, string> = { overview: 'Performance overview', audience: 'Know your audience', interactions: 'Every interaction counts', seo: 'Your presence in search' };
  return (
    <div className="workspace">
      <aside>
        <Brand />
        <div className="workspace-label">Your workspace</div>
        <nav>{([['overview', 'Overview', BarChart3], ['audience', 'Audience', Globe2], ['interactions', 'Interactions', MousePointer2], ['seo', 'Search & SEO', Search]] as const).map(([id, label, Icon]) => (
          <button key={id} className={tab === id ? 'active' : ''} aria-current={tab === id ? 'page' : undefined} onClick={() => setTab(id)}><Icon size={17} />{label}</button>
        ))}</nav>
        <div className="sidebar-bottom"><ShieldCheck size={16} /><span>{clientEnabled ? 'Private dashboard' : 'Private review · customer access off'}</span></div>
        <button className="sign-out" onClick={async () => { try { await api('logout', { method: 'POST' }); setSession(false); setResult(null); } catch { setError('Unable to sign out. Please retry.'); } }}><LogOut size={16} />Sign out</button>
      </aside>
      <main className="content">
        <header>
          <div>
            <span className="eyebrow">The Desert Rose Gin Co.</span>
            <h1>{titles[tab]}</h1>
            <p>{result ? `${longDate(result.dates.startDate)} — ${longDate(result.dates.endDate)}` : 'Your website, measured.'}</p>
          </div>
          <div className="controls">
            <select aria-label="Reporting period" value={days} onChange={e => setDays(Number(e.target.value))}><option value={7}>Last 7 complete days</option><option value={28}>Last 28 complete days</option><option value={90}>Last 90 complete days</option></select>
            <button aria-label="Reload reports" disabled={busy} onClick={() => setRefresh(v => v + 1)}><RefreshCw size={17} /></button>
          </div>
        </header>
        {busy && <p className="notice" role="status">Reading your Google reports…</p>}
        {error && <p className="error" role="alert">{error}</p>}
        {result?.analytics.error && tab !== 'seo' && <p className="error">Analytics: {result.analytics.error}</p>}
        {tab === 'overview' && ga && <>
          <div className="metrics">{[['Active users', 'activeUsers'], ['Sessions', 'sessions'], ['Page views', 'screenPageViews'], ['Events', 'eventCount']].map(([label, key]) => <Metric key={key} label={label} value={Number(ga.summary[key] || 0)} previous={Number(ga.previous[key] || 0)} />)}</div>
          <Trend rows={ga.trend} start={result!.dates.startDate} end={result!.dates.endDate} />
          <div className="grid"><Table title="Most viewed pages" rows={ga.pages} label="pagePath" metric="screenPageViews" metricLabel="Views" /><Table title="How visitors find you" rows={ga.channels} label="sessionDefaultChannelGroup" metric="sessions" metricLabel="Sessions" /></div>
        </>}
        {tab === 'audience' && ga && <>
          <div className="grid"><Table title="Visitors by country" rows={ga.countries} label="country" metric="activeUsers" metricLabel="Active users" /><Table title="Devices" rows={ga.devices} label="deviceCategory" metric="activeUsers" metricLabel="Active users" /></div>
          <p className="notice">Location is approximate. Consent choices and browser blockers affect measured visitor counts.</p>
        </>}
        {tab === 'interactions' && ga && <>
          <Table title="Recorded events" rows={ga.events} label="eventName" metric="eventCount" metricLabel="Events" />
          <p className="notice">This shows events received by GA4. Checkout clicks do not establish completed sales. Product views, cart actions, and purchases appear only when their tracking is connected. Event totals are not a user conversion funnel.</p>
        </>}
        {tab === 'seo' && <>
          {result?.search.error && <p className="error">Search Console: {result.search.error}</p>}
          {seo && <>
            <div className="metrics"><Metric label="Google search clicks" value={seo.summary.clicks || 0} previous={seo.previous.clicks} /><Metric label="Search impressions" value={seo.summary.impressions || 0} previous={seo.previous.impressions} /><Metric label="Click-through rate" value={(seo.summary.ctr || 0) * 100} suffix="%" /><Metric label="Average position" value={seo.summary.position || 0} /></div>
            <SearchTable title="Queries that bring people to you" rows={seo.queries} />
            <SearchTable title="Landing pages in Google" rows={seo.pages} />
            <SearchTable title="Search performance by country" rows={seo.countries} />
            <p className="notice">Search Console data is delayed and may omit recent days or private queries. Average position reflects your own search appearances; this is not a competitor rank tracker. Technical site audits are not included in these performance reports.</p>
          </>}
        </>}
        <footer><span>Desert Rose · Private analytics</span><span>{result ? `Fetched ${new Date(result.generatedAt).toLocaleString('en-GB')} · reports cached for 5 minutes` : 'Google Analytics 4 + Google Search Console'}</span></footer>
      </main>
    </div>
  );
}
