/* Browser checks: install temporary dev tools as described in README.md. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {chromium} = require('playwright');
const acorn = require('acorn');

const plugin = path.resolve(__dirname, '../umedia.js');
const chrome = process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const base = 'https://umedia.click/modules/tv/search.php';
const xml = entries => '<?xml version="1.0"?><items>' + entries.map(e => '<channel>' +
    '<title><![CDATA[' + e.title + ']]></title>' +
    '<description><![CDATA[<div data-parsing="year">' + (e.year || '') + '</div>' +
    '<div data-parsing="category">' + (e.type || '') + '</div>' +
    '<div data-parsing="title-original">' + (e.original || '') + '</div>]]></description>' +
    (e.folder ? '<playlist_url><![CDATA[' + e.folder + ']]></playlist_url>' : '') +
    (e.stream ? '<stream_url><![CDATA[' + e.stream + ']]></stream_url>' : '') + '</channel>').join('') + '</items>';
const folder = id => base + '?cat_id=' + id;
const stream = name => 'http://cdn8.umedia.click/MediaD/' + encodeURIComponent(name);
const nativePlaylistSource = process.argv.includes('--native')
    ? require('node:child_process').execFileSync('curl', ['-fsSL', '--connect-timeout', '8', '--max-time', '20',
        'https://raw.githubusercontent.com/yumata/lampa-source/main/src/interaction/player/playlist.js'], {encoding: 'utf8'})
        .replace(/^import .*$/gm, '').replace('export default', 'return')
    : null;

async function harness(browser, responses, ready = true, live = false) {
    const page = await browser.newPage();
    page.setDefaultTimeout(15000);
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    if (!live) await page.route('https://**umedia.click/**', async route => {
        const u = new URL(route.request().url());
        const key = u.searchParams.has('search') ? 'search:' + u.searchParams.get('search') : u.href;
        const value = responses[key];
        if (typeof value === 'function') return value(route);
        await route.fulfill({status: value === undefined ? 404 : 200,
            headers: {'access-control-allow-origin': '*', 'content-type': 'application/xml'}, body: value || ''});
    });
    await page.setContent('<main id="card"><div class="full-start-new__buttons"><div class="button--play"></div></div></main>');
    await page.addScriptTag({path: require.resolve('jquery')});
    await page.evaluate(ready => {
        window.state = {listeners: {}, menu: null, modal: null, plays: [], playlist: [], focus: 'content', notices: [], manifests: []};
        window.appready = ready;
        window.Lampa = {
            Listener: {follow: (name, fn) => (state.listeners[name] ||= []).push(fn)},
            Manifest: {},
            Select: {show: options => {state.menu = options; state.focus = 'select';}, opened: () => !!state.menu},
            Modal: {open: options => {state.modal = options; state.focus = 'modal';}, close: () => {state.modal = null;}},
            Template: {get: () => $('<div>Загрузка…</div>')},
            Controller: {enabled: () => ({name: state.focus}), toggle: name => {state.focus = name;}},
            Input: {edit: (options, callback) => {state.input = {options, callback};}},
            Noty: {show: message => state.notices.push(message)},
            Timeline: {view: hash => ({hash})},
            Utils: {hash: value => value},
            Player: {play: data => {state.plays.push(data);}, playlist: data => {state.playlist = data;}, callback: fn => {state.playerBack = fn;}}
        };
        Object.defineProperty(Lampa.Manifest, 'plugins', {set: value => state.manifests.push(value)});
        state.emit = (name, event) => (state.listeners[name] || []).forEach(fn => fn(event));
        state.card = card => state.emit('full', {type: 'complite', data: {movie: card}, object: {activity: {render: () => $('#card')}}});
    }, ready);
    await page.addScriptTag({path: plugin});
    return {page, errors};
}
async function open(page, card) {
    await page.evaluate(card => {state.card(card); $('.view--umedia').trigger('hover:enter');}, card);
}
async function menu(page, title) {
    await page.waitForFunction(title => state.menu && state.menu.title.includes(title) && !state.modal, title, {timeout: 15000});
    return page.evaluate(() => ({title: state.menu.title, items: state.menu.items.map(i => ({title: i.title, subtitle: i.subtitle}))}));
}
async function choose(page, index) {
    await page.evaluate(index => {const options = state.menu; state.menu = null; options.onSelect(options.items[index]);}, index);
}

(async () => {
    acorn.parse(fs.readFileSync(plugin, 'utf8'), {ecmaVersion: 5});
    console.log('PASS ES5 syntax');
    const browser = await chromium.launch({executablePath: fs.existsSync(chrome) ? chrome : undefined, headless: true});
    try {
        let h = await harness(browser, {}, false);
        await h.page.evaluate(() => {state.emit('app', {type: 'ready'}); state.emit('app', {type: 'ready'});});
        await h.page.addScriptTag({path: plugin});
        await h.page.evaluate(() => {state.card({title: 'Test'}); state.card({title: 'Test'});});
        assert.deepEqual(await h.page.evaluate(() => [state.manifests.length, $('.view--umedia').length]), [1, 1]);
        assert.deepEqual(h.errors, []);
        await h.page.close();
        console.log('PASS readiness, duplicate load and duplicate card events');

        h = await harness(browser, {});
        await h.page.evaluate(() => state.emit('full', {
            type: 'complite', data: {movie: {title: 'Test'}}, body: $('#card'),
            object: {activity: {render: () => $('<div>Another activity</div>')}}
        }));
        assert.equal(await h.page.locator('.view--umedia').count(), 1);
        await h.page.close();
        console.log('PASS card event body takes priority over activity render');

        const found = xml([
            {title: 'Дюна', year: '1984', type: 'video', folder: folder(1)},
            {title: 'Дюна', year: '2021', type: 'video', original: 'Dune', folder: folder(2)},
            {title: 'Дюна <img src="tv_series.png">', year: '2000', type: 'serial', folder: folder(3)}
        ]);
        h = await harness(browser, {'search:Дюна': found, 'search:Dune': found,
            [folder(2)]: xml([{title: 'Дюна 1080p', stream: stream('Дюна 2021 HD 1080p.mkv')},
                {title: 'Дюна 4K', stream: stream('Дюна 2021 UHD.mkv')}])});
        await open(h.page, {id: 42, title: 'Дюна', original_title: 'Dune', release_date: '2021-10-01'});
        let m = await menu(h.page, 'выберите совпадение');
        assert.equal(m.items.length, 4, 'deduplicate two search responses');
        assert.match(m.items[0].subtitle, /2021/);
        assert.match(m.items[1].subtitle, /год отличается/);
        assert.equal(await h.page.evaluate(() => state.plays.length), 0);
        await choose(h.page, 0);
        await menu(h.page, 'Дюна');
        await choose(h.page, 1);
        let playback = await h.page.evaluate(() => ({plays: state.plays, playlist: state.playlist}));
        assert.equal(playback.plays[0].movie.id, 42);
        assert.equal(playback.playlist.length, 1, 'movie alternatives must not auto-play');
        assert.equal(playback.plays[0].playlist.length, 1, 'launch data contains only the chosen movie version');
        assert.match(decodeURIComponent(playback.plays[0].url), /^https:\/\/cdn8\.umedia\.click\/MediaD\/Дюна 2021 UHD.mkv$/);
        await h.page.evaluate(() => state.playerBack());
        await menu(h.page, 'Дюна');
        await h.page.evaluate(() => state.menu.onBack());
        await menu(h.page, 'выберите совпадение');
        assert.deepEqual(h.errors, []);
        await h.page.close();
        console.log('PASS search ranking, deduplication, versions, direct playback and return navigation');

        h = await harness(browser, {'search:Сериал': xml([{title: 'Сериал', type: 'serial', folder: folder(10)}]),
            [folder(10)]: xml([{title: 'Сезон 01', folder: folder(11)}]),
            [folder(11)]: xml([
                {title: 'Серия 3', stream: stream('Сериал s01e03.mkv')},
                {title: 'Серия 2 720p', stream: stream('Сериал s01e02 720p.mkv')},
                {title: 'Серия 1', stream: stream('Сериал s01e01.mkv')},
                {title: 'Серия 2 1080p', stream: stream('Сериал s01e02 1080p.mkv')}
            ])});
        if (nativePlaylistSource) await h.page.evaluate(source => {
            function bus() {
                const events = {};
                return {follow: (name, fn) => (events[name] ||= []).push(fn),
                    send: (name, value) => (events[name] || []).forEach(fn => fn(value))};
            }
            const player = {listener: bus(), playdata: () => state.current || {}};
            const panel = {listener: bus()};
            const video = {listener: bus()};
            const native = new Function('Subscribe', 'Select', 'Controller', 'Lang', 'Player', 'Panel', 'Video', 'Storage', source)(
                bus, Lampa.Select, Lampa.Controller, {translate: value => value}, player, panel, video, {field: () => true});
            native.init();
            Lampa.Player.play = data => {
                // Capture data at launch, before a later Player.playlist() could hide the bug.
                state.launch = JSON.parse(JSON.stringify(data));
                state.current = data;
                state.plays.push(data);
                player.listener.send('start', data);
            };
            Lampa.Player.playlist = list => {state.playlist = list; native.set(list);};
            native.listener.follow('select', event => {
                const list = native.get();
                player.listener.send('destroy', {});
                Lampa.Player.play(event.item);
                native.set(list);
            });
            state.native = native;
            state.video = video;
            state.panel = panel;
        }, nativePlaylistSource);
        await open(h.page, {name: 'Сериал', first_air_date: '2020-01-01'});
        await menu(h.page, 'выберите совпадение'); await choose(h.page, 0);
        await menu(h.page, 'Сериал'); await choose(h.page, 0);
        await menu(h.page, 'Сезон'); await choose(h.page, 3);
        playback = await h.page.evaluate(() => ({play: state.plays[0], playlist: state.playlist}));
        assert.deepEqual(playback.playlist.map(x => x.episode), [1, 2, 3]);
        assert.equal(playback.play.season, 1);
        assert.equal(playback.play.episode, 2);
        assert.deepEqual(playback.play.playlist.map(x => x.episode), [1, 2, 3], 'season is included in launch data, not only a later Player.playlist call');
        assert.equal(playback.play.playlist.findIndex(x => x.url === playback.play.url), 1, 'launch selects the second episode without dropping the first');
        assert(playback.play.playlist.every(x => !x.playlist), 'playlist must be serializable without recursive references');
        assert.match(decodeURIComponent(playback.playlist[1].url), /1080p/);
        if (nativePlaylistSource) {
            assert.deepEqual(await h.page.evaluate(() => [state.launch.playlist.length, state.native.position(), state.native.canNext()]), [3, 1, true]);
            await h.page.evaluate(() => state.panel.listener.send('next'));
            assert.deepEqual(await h.page.evaluate(() => [state.current.episode, state.native.get().length, state.native.canNext()]), [3, 3, false]);
            await h.page.evaluate(() => state.panel.listener.send('prev'));
            assert.equal(await h.page.evaluate(() => state.current.episode), 2);
            await h.page.evaluate(() => state.panel.listener.send('playlist'));
            assert.equal(await h.page.evaluate(() => state.menu.items.length), 3);
            await choose(h.page, 0);
            assert.equal(await h.page.evaluate(() => state.current.episode), 1);
            await h.page.evaluate(() => state.video.listener.send('ended'));
            assert.equal(await h.page.evaluate(() => state.current.episode), 2);
            assert.equal(await h.page.evaluate(() => state.native.get().length), 3);
            console.log('PASS official Lampa playlist: launch from episode 2, next, prev, episode list and auto-next');
        }
        assert.deepEqual(h.errors, []);
        await h.page.close();
        console.log('PASS series, seasons, episode ordering and selected encode');

        h = await harness(browser, {'search:Test': xml([
            {title: '<img src=x onerror="window.compromised=true">Test & More', type: 'video', folder: folder(20)},
            {title: 'Bad', stream: 'javascript:alert(1)'},
            {title: 'Foreign', folder: 'https://evil.example/playlist'},
            {title: 'Lookalike', stream: 'https://umedia.click.evil.example/a.mkv'},
            {title: 'Credentials', stream: 'https://user:pass@cdn8.umedia.click/a.mkv'}
        ])});
        await open(h.page, {title: 'Test'}); m = await menu(h.page, 'выберите совпадение');
        assert.equal(m.items.length, 2);
        assert.equal(m.items[0].title, 'Test &amp; More');
        assert.equal(await h.page.evaluate(() => !!window.compromised), false);
        await h.page.close();
        console.log('PASS inert provider HTML, escaped UI and URL allowlist');

        h = await harness(browser, {'search:Empty': xml([]), 'search:Ёлки & друзья': xml([])});
        await open(h.page, {title: 'Empty'}); await menu(h.page, 'ничего не найдено'); await choose(h.page, 0);
        await h.page.evaluate(() => state.input.callback('Ёлки & друзья'));
        m = await menu(h.page, 'ничего не найдено');
        assert.match(m.items[0].subtitle, /Ёлки &amp; друзья/);
        await h.page.close();
        console.log('PASS empty results and manual search encoding');

        h = await harness(browser, {'search:Broken': '<html>Login</html>'});
        await open(h.page, {title: 'Broken'}); await menu(h.page, 'некорректный XML');
        assert.equal(await h.page.evaluate(() => state.plays.length), 0);
        await h.page.close();
        console.log('PASS invalid provider response');

        let release;
        h = await harness(browser, {'search:Slow': async route => {
            await new Promise(resolve => { release = resolve; setTimeout(resolve, 3000); });
            try { await route.fulfill({status: 200, headers: {'access-control-allow-origin': '*'}, body: found}); } catch (_) {}
        }});
        const slowRequest = h.page.waitForRequest(u => u.url().includes('search=Slow'));
        await open(h.page, {title: 'Slow'});
        await slowRequest;
        await h.page.evaluate(() => state.modal.onBack());
        release();
        await h.page.waitForTimeout(100);
        assert.deepEqual(await h.page.evaluate(() => [state.menu, state.modal, state.focus, state.plays.length]), [null, null, 'content', 0]);
        await h.page.close();
        console.log('PASS Back cancels request and suppresses late response');

        if (process.argv.includes('--live')) {
            for (const card of [
                {title: 'Ты не ты', release_date: '2014-01-01'},
                {name: 'Арсеньев', first_air_date: '2026-01-01'}
            ]) {
                h = await harness(browser, {}, true, true);
                await open(h.page, card);
                m = await menu(h.page, 'выберите совпадение');
                assert(m.items.length > 1, 'live search found a provider title');
                await choose(h.page, 0);
                await h.page.waitForFunction(() => state.menu && !state.modal);
                if (card.name) {
                    await choose(h.page, 0);
                    await menu(h.page, 'Сезон');
                }
                await choose(h.page, 0);
                playback = await h.page.evaluate(() => ({play: state.plays[0], playlist: state.playlist}));
                assert.match(playback.play.url, /^https:\/\/[a-z0-9.-]+\.umedia\.click\//);
                assert.deepEqual(h.errors, []);
                console.log('PASS live provider: ' + (card.title || card.name) + ', playlist entries=' + playback.playlist.length);
                await h.page.close();
            }
        }
    } finally { await browser.close(); }
})().catch(err => {console.error(err); process.exitCode = 1;});
