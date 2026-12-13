(() => {
	const doc = document, $ = s => doc.querySelector(s), all = s => doc.querySelectorAll(s);
	const role = n => $(`[data-role=${n}]`), {lang, dataset: page} = doc.documentElement;
	const {tracker} = page;
	const metric = detail => window.dispatchEvent(new CustomEvent('site:metric', {detail}));
	if (!tracker) return;
	const beg = role('beg'), count = role('beg-count');
	const epoch = beg && `mode-${page.latestId || 'none'}-${beg.dataset.mode}`;
	const refresh = typeof resetPageRefresh === 'function' ? resetPageRefresh(tracker, page.status, epoch) : null;
	function store(k, v) {
		k = 'resets-' + k;
		try { if (v == null) return localStorage[k]; localStorage[k] = v; } catch {}
	}
	const api = async (u, o) => { const r = await fetch(`/api/${u}?tracker=${tracker}`, o); if (!r.ok) throw Error(r.status); return r.json(); };
	const dark = matchMedia('(prefers-color-scheme: dark)'), toggle = role('theme');
	const colors = Array.from(all('meta[name=theme-color]'), m => [m, m.media.includes('dark')]);
	function theme() {
		const night = page.theme ? page.theme === 'dark' : dark.matches;
		for (const [m, isDark] of colors) m.media = isDark === night ? 'all' : 'not all';
		if (toggle) toggle.ariaPressed = night;
		return night;
	}
	if (toggle) toggle.onclick = () => { store('theme', page.theme = theme() ? 'light' : 'dark'); theme(); };
	dark.onchange = theme;
	theme();
	let mode = store('time-mode') === 'pt' ? 'pt' : 'local';
	const mob = role('time-switch'), btns = all('[data-time-mode]');
	function times() {
		const now = Date.now(), timeZone = mode === 'pt' ? 'America/Los_Angeles' : undefined;
		const format = trackerTimeFormat(lang, mode, now, timeZone);
		for (const el of all('time[datetime]')) el.textContent = format(el.dateTime, el.dataset);
		ResetHistory.refresh(timeZone, now);
		for (const b of btns) b.ariaPressed = b.dataset.timeMode === mode;
		if (mob) mob.firstElementChild.textContent = mob.dataset[mode];
	}
	const setMode = v => { store('time-mode', mode = v); times(); };
	for (const b of btns) b.onclick = () => setMode(b.dataset.timeMode);
	if (mob) mob.onclick = () => setMode(mode === 'pt' ? 'local' : 'pt');
	times();
	const menu = $('.lang-menu');
	if (menu) {
		doc.onclick = e => { if (!menu.contains(e.target)) menu.open = false; };
		doc.onkeydown = ({key}) => { if (menu.open && key === 'Escape') { menu.open = false; menu.firstElementChild?.focus(); } };
	}
	const more = role('show-all'), list = $('[data-collapsible]');
	if (more && list) more.onclick = () => {
		const open = !list.classList.toggle('collapsed');
		more.ariaExpanded = open;
		more.textContent = more.dataset[open ? 'less' : 'more'];
	};
	if (beg && count) {
		let add = 0, busy, timer, base = +count.dataset.count;
		function show() {
			const total = count.dataset.count = base + add;
			count.textContent = total.toLocaleString(lang);
			beg.title = beg.dataset.label.replace('{count}', count.textContent);
		}
		async function sync() {
			if (busy) return;
			busy = true;
			const n = Math.min(20, add);
			if (n) metric('plea_request');
			try {
				const s = await api('reset-requests', n ? {method:'POST', headers:{'content-type':'application/json'}, body:JSON.stringify({tracker,n})} : undefined);
				if (s.mode !== beg.dataset.mode) refresh?.(`mode-${s.epoch}-${s.mode}`);
				base = s.count;
				beg.disabled = !s.writable;
				if (n) metric('plea_success');
			} catch { if (n) metric('plea_error'); }
			add -= n;
			show();
			busy = false;
			if (add) later();
		}
		function later() { clearTimeout(timer); timer = setTimeout(sync, 800); }
		beg.onclick = () => { add++; show(); later(); };
		setInterval(sync, 30000);
	}
	const push = role('push'), hint = role('push-hint'), key = 'alerts-' + tracker, N = window.Notification;
	function alerts(init) {
		const perm = N?.permission, on = perm === 'granted' && store(key) === '1';
		const k = !N ? 'Unsupported' : perm === 'denied' ? 'Blocked' : on ? 'On' : 'Off';
		if (push && hint) hint.textContent = init && !on ? '' : push.dataset['hint' + k];
		if (push) push.ariaPressed = on;
		return on;
	}
	if (push) push.onclick = async () => {
		const on = alerts();
		metric('alert_request');
		try { if (N) store(key, !on && await N.requestPermission() === 'granted' ? 1 : 0); } catch {}
		metric(on === alerts() ? 'alert_error' : on ? 'alert_disabled' : 'alert_enabled');
	};
	alerts(true);
	setInterval(async () => {
		times();
		if (doc.hidden) return;
		try {
			const {data: s} = await api('v1/status'), r = s.latest_reset, id = r?.id ?? null;
			if (/^[0-9a-f]{64}$/.test(s.content_version)) {
				refresh?.(s.content_version);
			}
			if (id && id !== page.latestId && alerts()) {
				const fmt = trackerTimeFormat(lang, mode, Date.now());
				const post = ResetPost.format(r, lang, m => fmt(m.iso, trackerMentionOptions(m)));
				const body = [post.text, ...post.extra].filter(Boolean).join('\n');
				new N($('h1')?.textContent || doc.title, {body});
			}
		} catch {}
	}, 60000);
})();
