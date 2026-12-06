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
    ? nativeSource('src/interaction/player/playlist.js')
    : null;
function nativeSource(file) {
    return require('node:child_process').execFileSync('curl', ['-fsSL', '--connect-timeout', '8', '--max-time', '20',
        'https://raw.githubusercontent.com/yumata/lampa-source/main/' + file], {encoding: 'utf8'})
        .replace(/^import .*$/gm, '').replace('export default', 'return');
}
const nativeTimelineSource = nativePlaylistSource ? nativeSource('src/interaction/timeline.js') : null;
const nativePlayerTimelineSource = nativePlaylistSource ? nativeSource('src/interaction/player/timeline.js') : null;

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
    await page.route('https://umedia-test.invalid/', route => route.fulfill({body: '<!doctype html><meta charset="utf-8">', contentType: 'text/html; charset=utf-8'}));
    await page.goto('https://umedia-test.invalid/');
    await page.setContent('<!doctype html><meta charset="utf-8"><main id="card"><div class="full-start-new__buttons"><div class="button--play"></div></div></main>');
    await page.addScriptTag({path: require.resolve('jquery')});
    await page.evaluate(ready => {
        window.state = {listeners: {}, menu: null, modal: null, plays: [], playlist: [], focus: 'content', notices: [], manifests: [], history: []};
        window.appready = ready;
        window.Lampa = {
            Listener: {follow: (name, fn) => (state.listeners[name] ||= []).push(fn),
                send: (name, value) => (state.listeners[name] || []).forEach(fn => fn(value))},
            Manifest: {},
            Select: {show: options => {state.menu = options; state.focus = 'select';}, opened: () => !!state.menu, hide: () => {state.menu = null;}},
            Modal: {open: options => {state.modal = options; state.focus = 'modal';}, close: () => {state.modal = null;}},
            Template: {get: () => $('<div>Загрузка…</div>')},
            Controller: {enabled: () => ({name: state.focus}), toggle: name => {state.focus = name;}},
            Input: {edit: (options, callback) => {state.input = {options, callback};}},
            Noty: {show: message => state.notices.push(message)},
            Timeline: {view: hash => ({hash})},
            Utils: {hash: value => value, onceInit: fn => fn,
                secondsToTime: value => {value = Math.floor(value); return Math.floor(value / 60) + ':' + String(value % 60).padStart(2, '0');}},
            Favorite: {add: (where, card) => state.history.push({where, card})},
            Player: {play: data => {state.plays.push(data);}, playlist: data => {state.playlist = data;}, callback: fn => {state.playerBack = fn;}}
        };
        Object.defineProperty(Lampa.Manifest, 'plugins', {set: value => state.manifests.push(value)});
        state.emit = (name, event) => (state.listeners[name] || []).forEach(fn => fn(event));
        state.card = card => state.emit('full', {type: 'complite', data: {movie: card}, object: {activity: {render: () => $('#card')}}});
    }, ready);
    if (nativeTimelineSource) await page.evaluate(source => {
        state.bus = function () {
            const events = {};
            return {follow: (name, fn) => (events[name] ||= []).push(fn),
                send: (name, value) => (events[name] || []).forEach(fn => fn(value))};
        };
        state.settings = {player_timecode: 'continue'};
        state.account = {Permit: {sync: false}, hasPremium: () => false};
        Lampa.Storage = {
            get: (name, fallback) => {const raw = localStorage.getItem(name); return raw === null ? fallback : JSON.parse(raw);},
            set: (name, value) => localStorage.setItem(name, JSON.stringify(value)),
            field: name => state.settings[name]
        };
        state.installTimeline = () => {
            Lampa.Timeline = new Function('Template', 'Storage', 'Socket', 'Utils', 'Account', 'Subscribe', 'Activity', source)(
                Lampa.Template, Lampa.Storage, {send: () => {}}, Lampa.Utils, state.account, state.bus, {renderLayers: () => []});
            Lampa.Timeline.init();
        };
        state.installTimeline();
    }, nativeTimelineSource);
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
async function longPress(page, index) {
    await page.evaluate(index => state.menu.onLong(state.menu.items[index]), index);
}
async function season(page, card) {
    await open(page, card);
    await menu(page, 'выберите совпадение'); await choose(page, 0);
    await menu(page, 'Сериал'); await choose(page, 0);
    await menu(page, 'Сезон');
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

        if (nativeTimelineSource) {
            const card = {id: 73, source: 'tmdb', name: 'Сериал', original_name: 'Shared Show', first_air_date: '2020-01-01'};
            const seriesResponses = {
                'search:Сериал': xml([{title: 'Сериал', type: 'serial', folder: folder(30)}]),
                'search:Shared Show': xml([{title: 'Сериал', type: 'serial', folder: folder(30)}]),
                [folder(30)]: xml([{title: 'Сезон 01', folder: folder(31)}]),
                [folder(31)]: xml([1, 2, 3].map(n => ({title: 'Сериал s01e0' + n, stream: stream('Сериал s01e0' + n + '.mkv')})))
            };
            h = await harness(browser, seriesResponses);
            await h.page.evaluate(card => {
                state.sharedCard = card;
                // Existing progress created by another standard Lampa source.
                Lampa.Timeline.watchedEpisode(card, 1, 1, true).handler(95, 2280, 2400);
                Lampa.Timeline.watchedEpisode(card, 1, 2, true).handler(25, 600, 2400);
            }, card);
            await season(h.page, card);
            m = await menu(h.page, 'Сезон');
            assert.match(m.items[0].title, /^✓ /);
            assert.match(m.items[1].subtitle, /Продолжить с 10:00/);
            await choose(h.page, 1);
            assert.deepEqual(await h.page.evaluate(() => [state.plays[0].timeline.time,
                state.plays[0].timeline.hash === Lampa.Timeline.watchedEpisode(state.sharedCard, 1, 2, true).hash,
                state.plays[0].timeline === state.playlist[1].timeline]), [600, true, true]);
            await h.page.evaluate(source => {
                const player = {listener: state.bus()};
                state.seeks = [];
                const video = {listener: state.bus(), to: seconds => state.seeks.push(seconds)};
                const tracker = new Function('Video', 'Storage', 'Select', 'Lang', 'Utils', 'Player', source)(
                    video, Lampa.Storage, Lampa.Select, {translate: text => text}, Lampa.Utils, player);
                tracker.init();
                player.listener.send('start', state.plays[0]);
                video.listener.send('timeupdate', {current: 0, duration: 2400});
                video.listener.send('timeupdate', {current: 900, duration: 2400});
                tracker.destroy(); // Same save path as closing the native player or switching episodes.
            }, nativePlayerTimelineSource);
            assert.deepEqual(await h.page.evaluate(() => [state.seeks[0], state.playlist[1].timeline.time,
                Lampa.Timeline.watchedEpisode(state.sharedCard, 1, 2, true).time]), [600, 900, 900]);
            await h.page.evaluate(() => {state.installTimeline(); state.playerBack();});
            m = await menu(h.page, 'Сезон');
            assert.match(m.items[1].subtitle, /Продолжить с 15:00/);
            assert.deepEqual(await h.page.evaluate(() => [state.history[0].where, state.history[0].card.id]), ['history', 73]);
            await longPress(h.page, 1); await choose(h.page, 1);
            m = await menu(h.page, 'Сезон');
            assert.match(m.items[1].title, /^✓ /);
            assert.equal(await h.page.evaluate(() => Lampa.Timeline.watchedEpisode(state.sharedCard, 1, 2)), 95);
            await longPress(h.page, 1); await choose(h.page, 2);
            assert.equal(await h.page.evaluate(() => Lampa.Timeline.watchedEpisode(state.sharedCard, 1, 2)), 0);
            assert.deepEqual(h.errors, []);
            await h.page.close();
            console.log('PASS native shared timeline: other source → Umedia resume → save → reload → other source, watched/reset and history');

            const movie = {id: 74, source: 'tmdb', title: 'Фильм', original_title: 'Shared Movie', release_date: '2020-01-01'};
            h = await harness(browser, {
                'search:Фильм': xml([{title: 'Фильм', type: 'video', folder: folder(40)}]),
                'search:Shared Movie': xml([{title: 'Фильм', type: 'video', folder: folder(40)}]),
                [folder(40)]: xml([{title: '1080p', stream: stream('Фильм 1080p.mkv')}, {title: '4K', stream: stream('Фильм UHD.mkv')}])
            });
            await h.page.evaluate(card => {state.sharedCard = card; Lampa.Timeline.watched(card, true).handler(10, 600, 6000);}, movie);
            await open(h.page, movie); await menu(h.page, 'выберите совпадение'); await choose(h.page, 0);
            await menu(h.page, 'Фильм'); await choose(h.page, 0);
            assert.equal(await h.page.evaluate(() => state.plays[0].timeline.time), 600);
            await h.page.evaluate(() => {state.plays[0].timeline.handler(30, 1800, 6000); state.playerBack();});
            await menu(h.page, 'Фильм'); await choose(h.page, 1);
            assert.deepEqual(await h.page.evaluate(() => [state.plays[1].timeline.time,
                state.plays[0].url !== state.plays[1].url, state.plays[0].timeline.hash === state.plays[1].timeline.hash]), [1800, true, true]);
            await h.page.close();
            console.log('PASS movie progress shared with other sources and video qualities');

            h = await harness(browser, seriesResponses);
            await h.page.evaluate(({card, url}) => {
                state.sharedCard = card;
                Lampa.Timeline.view(Lampa.Utils.hash('umedia:' + url)).handler(40, 960, 2400);
            }, {card, url: stream('Сериал s01e02.mkv').replace('http:', 'https:')});
            await season(h.page, card); await choose(h.page, 1);
            assert.equal(await h.page.evaluate(() => state.plays[0].timeline.time), 960);
            await h.page.evaluate(() => {
                state.plays[0].timeline.handler(45, 1080, 2400);
                state.installTimeline();
                state.playerBack();
            });
            assert.equal(await h.page.evaluate(() => Lampa.Timeline.watchedEpisode(state.sharedCard, 1, 2, true).time), 1080);
            await longPress(h.page, 1); await choose(h.page, 2);
            await choose(h.page, 1);
            assert.equal(await h.page.evaluate(() => state.plays[1].timeline.time), 0, 'old URL resume must not override an explicit shared reset');
            await h.page.close();
            console.log('PASS old Umedia resume preserved and saved under shared identity; reset stays reset');

            h = await harness(browser, seriesResponses);
            await h.page.evaluate(card => {
                const old = Object.assign({}, card, {original_name: 'Old Shared Show'});
                Lampa.Timeline.watchedEpisode(old, 1, 2, true).handler(50, 1200, 2400);
            }, card);
            await season(h.page, card); await choose(h.page, 1);
            assert.equal(await h.page.evaluate(() => state.plays[0].timeline.time), 1200, 'card identity recovers progress after a title change');
            await h.page.close();
            console.log('PASS canonical card/season/episode metadata restores renamed-title progress');
        }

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
