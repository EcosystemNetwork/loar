const $ = (id) => document.getElementById(id);
const usd = (n) => `$${n.toFixed(2)}`;

/** Text always goes in as text, so nothing from a job or the network is markup. */
function el(tag, props = {}, ...kids) {
  const n = Object.assign(document.createElement(tag), props);
  n.append(...kids.filter((k) => k !== null && k !== false));
  return n;
}
const act = (name, value) => window.loar.act(name, value);
const button = (text, name, cls = '', value) =>
  el('button', {
    textContent: text,
    className: cls,
    id: `b-${name}`,
    onclick: () => act(name, value),
  });

const PAUSED = {
  user: 'You paused it.',
  'in-use': "You're using this computer. It starts after 5 minutes away.",
  'gpu-busy': 'Another program is using the graphics card.',
  battery: 'Running on battery.',
};
const STATUS = {
  stopped: 'Not connected',
  starting: 'Starting…',
  waiting: 'Waiting for clips',
  rendering: 'Rendering a clip',
  paused: 'Paused',
  error: 'Something went wrong. Trying again soon.',
};

const timeLeft = (n) =>
  n === null
    ? 'Working out how long this takes…'
    : n < 50
      ? 'Less than a minute left'
      : `About ${Math.round(n / 60)} min left`;

/** A labelled bar with its percentage in words as well. */
function bar(label, percent, note) {
  return el(
    'div',
    { className: 'bar' },
    el(
      'div',
      { className: 'barhead' },
      el('span', { textContent: note }),
      el('strong', { textContent: `${percent}%` })
    ),
    el('progress', { max: 100, value: percent, ariaLabel: label })
  );
}

function working(s) {
  const x = s.progress;
  return el(
    'section',
    {},
    el('h2', {
      textContent:
        x?.step ?? (s.busy === 'connect' ? 'Allow this GPU in your browser' : 'Getting ready…'),
    }),
    s.busy === 'connect'
      ? el('div', {}, ...s.connectLines.map((t) => el('p', { className: 'soft', textContent: t })))
      : x
        ? el(
            'div',
            {},
            x.of > 1 && el('p', { className: 'soft', textContent: `Step ${x.number} of ${x.of}` }),
            bar(x.step, x.percent, timeLeft(x.secondsLeft))
          )
        : el('progress', { ariaLabel: 'Getting ready' }),
    (s.busy === 'setup' || s.busy === 'storyboards') &&
      el('p', {
        className: 'soft',
        textContent:
          s.busy === 'setup'
            ? 'You can keep using your computer. If this stops, it picks up where it left off.'
            : 'Other rendering waits until this is done.',
      }),
    el('div', { className: 'row' }, button('Cancel', 'cancel'))
  );
}

function earnings(s) {
  const e = s.estimate;
  if (!e) return null;
  const power = e.rows[0].powerUsdPerDay !== null;
  return el(
    'section',
    {},
    el('h2', { textContent: 'What sharing could earn' }),
    el('p', { textContent: `Your test clip took ${s.settings.speed.seconds} seconds.` }),
    e.tooSlow &&
      el('p', {
        textContent: 'That is too slow to share for pay. You can still render your own clips.',
      }),
    el(
      'table',
      {},
      el(
        'tr',
        {},
        el('th', { textContent: 'If busy' }),
        el('th', { textContent: 'You earn a day' }),
        power && el('th', { textContent: 'Power costs' })
      ),
      ...e.rows.map((r) =>
        el(
          'tr',
          {},
          el('td', { textContent: `${r.busyPercent}% of the time` }),
          el('td', { textContent: usd(r.usdPerDay) }),
          power && el('td', { textContent: usd(r.powerUsdPerDay) })
        )
      )
    ),
    el('p', {
      className: 'soft',
      textContent:
        'An estimate at trial prices, for 480p clips. LOAR cannot promise work. Power counts the graphics card only.',
    }),
    power &&
      el(
        'label',
        {},
        'Your electricity price, $ per kWh',
        el('input', {
          type: 'number',
          step: '0.01',
          min: '0',
          max: '5',
          id: 'kwh',
          value: s.settings.usdPerKwh,
          onchange: (ev) => act('usdPerKwh', ev.target.value),
        })
      ),
    el('div', { className: 'row' }, button('Test again', 'test'))
  );
}

const gbText = (bytes) => `${Math.max(1, Math.round(bytes / 1e9))} GB`;

/** What this card downloads, one checkbox per kind, with sizes. */
function planList(s, intro) {
  const plan = s.plan ?? [];
  const chosen = plan.filter((i) => i.chosen);
  const total = chosen.reduce((n, i) => n + i.bytes, 0) + (s.installed ? 0 : (s.runtimeBytes ?? 0));
  return el(
    'div',
    { className: 'plan' },
    el('p', { textContent: intro }),
    ...plan.map((i) =>
      el(
        'label',
        {},
        el('input', {
          type: 'checkbox',
          id: `c-want-${i.kind}`,
          checked: i.chosen,
          disabled: i.chosen && chosen.length === 1,
          onchange: (e) => act('want', { kind: i.kind, on: e.target.checked }),
        }),
        `${i.label} · ${gbText(i.bytes)}`
      )
    ),
    !s.installed &&
      el('p', {
        className: 'soft',
        textContent: `About ${gbText(total)} in all, including ${gbText(s.runtimeBytes ?? 0)} for the engine. Files you already have are reused.`,
      })
  );
}

/** Blender is extra: a button to add it, or to install it again if it breaks. */
function storyboards(s) {
  const b = s.storyboards;
  if (!b) return null;
  return el(
    'section',
    {},
    el('h2', { textContent: '3D storyboards' }),
    el('p', {
      textContent: b.ready
        ? 'Ready. This computer can stage your scenes in Blender, one picture per shot.'
        : `Stage your scenes in Blender, one picture per shot. Downloads about ${(b.bytes / 1e9).toFixed(1)} GB, then renders a test picture.`,
    }),
    el(
      'div',
      { className: 'row' },
      b.ready
        ? button('Install again', 'storyboards', 'link')
        : button('Add 3D storyboards', 'storyboards')
    )
  );
}

/** "Version 0.1.3 · Up to date" with a button to check now. */
function versionLine(s) {
  const u = s.updateStatus ?? { state: 'idle' };
  const words = {
    unsupported: 'Updates: download new versions from loar.fun',
    idle: '',
    checking: 'Checking for updates…',
    current: "You're up to date",
    downloading: `Downloading ${u.version ? `version ${u.version}` : 'an update'}… ${u.percent ?? 0}%`,
    ready: `Version ${u.version} is ready`,
    error: u.message,
  }[u.state];
  const canCheck = u.state === 'idle' || u.state === 'current' || u.state === 'error';
  return el(
    'p',
    { className: 'soft version' },
    `Version ${s.version}${words ? ` · ${words}` : ''} `,
    canCheck && button('Check for updates', 'checkUpdate', 'link'),
    u.state === 'unsupported' && button('Open download page', 'website', 'link')
  );
}

function check(text, name, on) {
  return el(
    'label',
    {},
    el('input', {
      type: 'checkbox',
      id: `c-${name}`,
      checked: on,
      onchange: (e) => act(name, e.target.checked),
    }),
    text
  );
}

let logOpen = false;
function render(s) {
  if (!s) return;
  const focus = document.activeElement?.id;
  if (focus === 'kwh' && s.busy === null) return; // don't redraw under someone typing
  $('gpu').textContent = s.machine
    ? s.machine.gpuName
      ? `${s.machine.gpuName}, ${Math.round(s.machine.memoryGb)} GB`
      : ''
    : 'Checking this computer…';
  $('problem').hidden = !s.problem;
  $('problem').textContent = s.problem ?? '';
  const parts = [];
  if (s.updateReady)
    parts.push(
      el(
        'section',
        {},
        el('h2', { textContent: `Version ${s.updateReady} is ready` }),
        el('p', {
          textContent:
            "It installs by itself when you're away. Your models, settings and connection stay.",
        }),
        el('div', { className: 'row' }, button('Restart and update', 'update', 'main'))
      )
    );
  if (!s.verdict) {
    // still checking
  } else if (!s.verdict.ok) {
    parts.push(
      el(
        'section',
        {},
        el('h2', { textContent: "This computer can't render clips" }),
        el('p', { textContent: s.verdict.message })
      )
    );
  } else if (s.busy) {
    parts.push(working(s));
  } else if (!s.installed) {
    parts.push(
      el(
        'section',
        {},
        el('h2', { textContent: 'Set up this computer' }),
        s.verdict.message && el('p', { textContent: s.verdict.message }),
        planList(s, 'Picked for your graphics card. Untick anything you don\u2019t need:'),
        s.verdict.fullVideo &&
          !(s.settings.skip ?? []).includes('video') &&
          el('p', {
            className: 'soft',
            textContent: 'Then it renders a test clip so you can see what your GPU could earn.',
          }),
        el('div', { className: 'row' }, button('Set up', 'setup', 'main')),
        el(
          'p',
          { className: 'soft' },
          s.settings.modelDirs[0]
            ? `Will reuse matching files in ${s.settings.modelDirs[0]}. `
            : 'Already use ComfyUI? ',
          button('Choose its models folder', 'pickModels', 'link')
        )
      )
    );
  } else {
    if (!s.connected) {
      parts.push(
        el(
          'section',
          {},
          el('h2', { textContent: 'Connect to LOAR' }),
          el('p', { textContent: 'Your browser opens so you can sign in and allow this GPU.' }),
          el('div', { className: 'row' }, button('Connect', 'connect', 'main'))
        )
      );
    } else {
      const byUser = s.work.pausedFor.includes('user');
      parts.push(
        el(
          'section',
          {},
          el('p', { className: 'status', textContent: STATUS[s.work.state] }),
          ...s.work.pausedFor.map((r) => el('p', { className: 'soft', textContent: PAUSED[r] })),
          s.clip && bar('Clip progress', s.clip.percent, `${s.clip.seconds}s so far`),
          s.work.error && el('p', { textContent: s.work.error }),
          el('p', {
            className: 'soft',
            textContent: `${s.clips} ${s.clips === 1 ? 'clip' : 'clips'} since the app opened`,
          }),
          el(
            'div',
            { className: 'row' },
            button(byUser ? 'Resume' : 'Pause', 'pause', 'main', !byUser),
            button('Sharing and earnings', 'website')
          ),
          el('p', {
            className: 'soft',
            textContent:
              "Only your own clips run here until you're approved to share and turn it on.",
          })
        ),
        el(
          'section',
          {},
          el('h2', { textContent: 'Settings' }),
          check("Only work when I'm away", 'onlyWhenAway', s.settings.onlyWhenAway),
          check('Start with this computer', 'startWithComputer', s.settings.startWithComputer),
          planList(s, 'What this computer makes (turning one off keeps its files):'),
          el('div', { className: 'row' }, button('Disconnect', 'disconnect'))
        )
      );
    }
    parts.push(storyboards(s));
    parts.push(earnings(s));
    if (s.log.length) {
      const d = el(
        'details',
        { open: logOpen },
        el('summary', { textContent: 'Activity' }),
        el('pre', { textContent: s.log.join('\n') })
      );
      d.ontoggle = () => (logOpen = d.open);
      parts.push(el('section', {}, d));
    }
  }
  parts.push(versionLine(s));
  $('main').replaceChildren(...parts.filter(Boolean));
  if (focus) $(focus)?.focus();
}

window.loar.onState(render);
window.loar.state().then(render);
