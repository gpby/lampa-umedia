/* Umedia for Lampa 0.1.3 — direct playback, no backend or runtime dependencies. */
(function () {
    'use strict';

    if (window.umedia_plugin) return;
    window.umedia_plugin = {version: '0.1.3'};

    var endpoint = 'https://umedia.click/modules/tv/search.php';
    var activeSession;
    var initialized = false;

    function clean(value) {
        return String(value || '').replace(/\s+/g, ' ').replace(/^\s+|\s+$/g, '');
    }

    function escape(value) {
        return String(value || '').replace(/[&<>"']/g, function (ch) {
            return {'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[ch];
        });
    }

    function normalize(value) {
        return clean(value).toLowerCase().replace(/ё/g, 'е')
            .replace(/['’`]/g, '').replace(/[^a-z0-9а-я]+/g, ' ').replace(/^\s+|\s+$/g, '');
    }

    function providerUrl(value, catalog) {
        var link = document.createElement('a');
        value = clean(value);
        if (!value) return '';
        if (value.charAt(0) === '/') value = 'https://umedia.click' + value;
        link.href = value;
        if (!/^https?:$/.test(link.protocol) || link.username || link.password) return '';
        if (catalog ? link.hostname !== 'umedia.click' : !/(^|\.)umedia\.click$/.test(link.hostname)) return '';
        if (link.port && link.port !== '80' && link.port !== '443') return '';
        link.protocol = 'https:';
        link.port = '';
        link.hash = '';
        return link.href;
    }

    function parse(xml) {
        var doc = new DOMParser().parseFromString(xml, 'text/xml');
        if (doc.getElementsByTagName('parsererror').length || !doc.documentElement || doc.documentElement.nodeName !== 'items') {
            throw new Error('Вместо каталога получен некорректный XML.');
        }
        var channels = doc.getElementsByTagName('channel');
        var result = [];
        function field(node, tag) {
            var found = node.getElementsByTagName(tag)[0];
            return found ? clean(found.textContent) : '';
        }
        for (var i = 0; i < channels.length; i++) {
            var node = channels[i];
            var rawTitle = field(node, 'title');
            // Parse untrusted markup in an inert document. Never insert provider HTML into Lampa.
            var titleDoc = new DOMParser().parseFromString(rawTitle, 'text/html');
            var info = new DOMParser().parseFromString(field(node, 'description'), 'text/html');
            function meta(name, fallback) {
                var el = info.querySelector('[data-parsing="' + name + '"]') || (fallback && info.querySelector(fallback));
                return el ? clean(el.textContent) : '';
            }
            var folder = providerUrl(field(node, 'playlist_url'), true);
            var stream = providerUrl(field(node, 'stream_url'), false);
            if (!folder && !stream) continue;
            var category = meta('category');
            var year = meta('year', '#filmYear').match(/(?:19|20)\d{2}/);
            result.push({
                title: clean(titleDoc.body.textContent) || 'Без названия',
                original: meta('title-original'),
                year: year ? year[0] : '',
                type: category === 'serial' || /tv_series\.png/i.test(rawTitle) ? 'tv' : (category === 'video' ? 'movie' : ''),
                kp: meta('kinopoisk-id'),
                folder: folder,
                stream: stream
            });
        }
        return result;
    }

    function cardYear(card) {
        var year = clean(card.release_date || card.first_air_date || card.year).match(/^(?:19|20)\d{2}/);
        return year ? year[0] : '';
    }

    function cardType(card) {
        return card.media_type === 'tv' || card.first_air_date || card.name && !card.title ? 'tv' : 'movie';
    }

    function titles(card) {
        var list = [];
        [card.title || card.name, card.original_title || card.original_name].forEach(function (value) {
            value = clean(value);
            if (value && !list.some(function (item) { return normalize(item) === normalize(value); })) list.push(value);
        });
        return list;
    }

    function rank(item, card) {
        var names = titles(card).map(normalize);
        var exact = names.indexOf(normalize(item.title)) !== -1 || item.original && names.indexOf(normalize(item.original)) !== -1;
        var year = cardYear(card);
        var kp = clean(card.kinopoisk_id || card.kp_id);
        // ponytail: title/year ranking cannot prove a TMDB identity; always let the viewer choose.
        var score = exact ? 1000 : 0;
        if (kp && item.kp === kp) score += 2000;
        if (item.year && year) score += item.year === year ? 80 : -80;
        if (item.type) score += item.type === cardType(card) ? 20 : -30;
        return score;
    }

    function filename(item) {
        var value = item.stream.split('/').pop().split('?')[0];
        try { value = decodeURIComponent(value); } catch (ignore) {}
        return value || item.title;
    }

    function episodeInfo(entry) {
        var match = (filename(entry) + ' ' + entry.title).match(/s(\d+)[ ._-]*e(\d+)/i);
        return match ? {season: Number(match[1]), episode: Number(match[2])} : null;
    }

    function progressLabel(view) {
        if (view.percent >= 90) return 'Просмотрено';
        if (view.time > 0) return 'Продолжить с ' + Lampa.Utils.secondsToTime(view.time) + ' · ' + (view.percent || 0) + '%';
        return view.percent > 0 ? 'Прогресс: ' + view.percent + '%' : '';
    }

    function Session(card) {
        var closed = false;
        var request;
        var loading = false;
        var generation = 0;
        var lastQuery = titles(card)[0] || '';
        var enabled = Lampa.Controller.enabled();
        var previousController = enabled && enabled.name;
        if (!previousController || /^(select|modal|keybord)$/.test(previousController)) previousController = 'content';

        function abort() {
            generation++;
            if (request) {
                request.abort();
                request = null;
            }
        }

        function finish() {
            closed = true;
            abort();
            closeLoading();
            Lampa.Controller.toggle(previousController);
        }

        this.cancel = finish;

        function closeLoading() {
            if (loading) {
                loading = false;
                Lampa.Modal.close();
            }
        }

        function select(title, items, onSelect, onBack, onLong) {
            if (closed) return;
            Lampa.Select.show({
                title: escape(title),
                items: items,
                onSelect: onSelect,
                onLong: onLong,
                onBack: onBack || finish
            });
        }

        function failure(message, retry, back) {
            select('Umedia: ' + message, [
                {title: 'Повторить запрос', action: 'retry'},
                {title: 'Изменить поиск', action: 'search'},
                {title: 'Назад', action: 'back'}
            ], function (item) {
                if (item.action === 'retry') retry();
                else if (item.action === 'search') manualSearch(back);
                else back();
            }, back);
        }

        function load(url, onSuccess, back) {
            if (closed) return;
            abort();
            var current = generation;
            var xhr = new XMLHttpRequest();
            request = xhr;
            loading = true;
            Lampa.Modal.open({
                title: 'Umedia — загрузка…',
                html: Lampa.Template.get('modal_loading'),
                size: 'small',
                onBack: function () {
                    abort();
                    closeLoading();
                    back();
                }
            });
            function done(error) {
                if (closed || current !== generation) return;
                request = null;
                closeLoading();
                if (error) {
                    failure(error, function () { load(url, onSuccess, back); }, back);
                    return;
                }
                var items;
                try { items = parse(xhr.responseText); }
                catch (err) {
                    failure(err.message, function () { load(url, onSuccess, back); }, back);
                    return;
                }
                onSuccess(items);
            }
            xhr.onload = function () { done(xhr.status >= 200 && xhr.status < 300 ? '' : 'Сервер ответил HTTP ' + xhr.status); };
            xhr.onerror = function () { done('Нет доступа к видеотеке. Проверьте сеть провайдера.'); };
            xhr.ontimeout = function () { done('Сервер не ответил за 20 секунд.'); };
            try {
                xhr.open('GET', url, true);
                xhr.timeout = 20000;
                xhr.send();
            }
            catch (err) { done('Не удалось отправить запрос к видеотеке.'); }
        }

        function manualSearch(back) {
            Lampa.Controller.toggle(previousController);
            Lampa.Input.edit({title: 'Поиск в Umedia', value: lastQuery, free: true, nosave: true}, function (value) {
                if (closed) return;
                value = clean(value);
                if (value.length < 2) {
                    Lampa.Noty.show('Введите хотя бы два символа.');
                    back();
                }
                else {
                    lastQuery = value.substring(0, 100);
                    search([lastQuery], []);
                }
            });
        }

        function showResults(items) {
            var sorted = items.slice().sort(function (a, b) { return rank(b, card) - rank(a, card); });
            var menu = sorted.map(function (item) {
                var details = [item.year || 'год не указан', item.type === 'tv' ? 'сериал' : (item.type === 'movie' ? 'фильм' : '')];
                if (item.original && normalize(item.original) !== normalize(item.title)) details.push(item.original);
                if (item.year && cardYear(card) && item.year !== cardYear(card)) details.push('год отличается от карточки');
                if (item.type && item.type !== cardType(card)) details.push('тип отличается от карточки');
                return {title: escape(item.title), subtitle: escape(details.filter(Boolean).join(' · ')), entry: item};
            });
            menu.push({title: 'Изменить поиск', subtitle: escape('Запрос: ' + lastQuery), action: 'search'});
            select(sorted.length ? 'Umedia — выберите совпадение' : 'Umedia — ничего не найдено', menu, function (item) {
                if (item.action === 'search') manualSearch(function () { showResults(items); });
                else openEntry(item.entry, function () { showResults(items); });
            });
        }

        function search(queries, collected) {
            if (!queries.length) { showResults(collected); return; }
            var query = queries[0];
            var url = endpoint + '?searchType=fileTitle&search=' + encodeURIComponent(query);
            load(url, function (items) {
                items.forEach(function (item) {
                    if (!collected.some(function (other) { return (other.folder || other.stream) === (item.folder || item.stream); })) collected.push(item);
                });
                search(queries.slice(1), collected);
            }, function () { if (collected.length) showResults(collected); else finish(); });
        }

        function progress(entry) {
            var legacyHash = Lampa.Utils.hash('umedia:' + entry.stream);
            var name = card.original_name || card.original_title;
            var ep = episodeInfo(entry);
            if (!name || cardType(card) === 'tv' && !ep) return Lampa.Timeline.view(legacyHash);

            // Same identity as Lampa's episode cards and online sources; independent of URL and quality.
            var hash = Lampa.Utils.hash(ep ? [ep.season, ep.season > 10 ? ':' : '', ep.episode, name].join('') : name);
            var linkedCard = ep && !card.original_name ? {id: card.id, source: card.source, original_name: name} : card;
            var meta = Lampa.Timeline.link ? Lampa.Timeline.link(linkedCard, ep && ep.season, ep && ep.episode) : null;
            var view = Lampa.Timeline.view(hash, meta);
            // Keep old Umedia resume points until the player saves them under the shared identity.
            // A shared record (including an explicit reset) takes priority over the old URL record.
            if (!view.percent && !view.time && !view.duration && !view.updated) {
                var legacy = Lampa.Timeline.view(legacyHash);
                view.percent = legacy.percent || 0;
                view.time = legacy.time || 0;
                view.duration = legacy.duration || 0;
            }
            return view;
        }

        function play(item, siblings, back) {
            var episode = episodeInfo(item);
            function playable(entry) {
                var name = filename(entry);
                var ep = episodeInfo(entry);
                var view = progress(entry);
                var data = {
                    url: entry.stream,
                    title: name.replace(/\.(mkv|mp4|avi|m4v|mov|ts|m3u8)$/i, ''),
                    subtitle: progressLabel(view),
                    movie: card,
                    timeline: view
                };
                if (ep) { data.season = ep.season; data.episode = ep.episode; }
                return data;
            }
            // A movie's different encodes are alternatives, never an auto-next playlist.
            var playlist = episode ? siblings.filter(function (entry) {
                var ep = episodeInfo(entry);
                return entry.stream && ep && ep.season === episode.season;
            }) : [item];
            var episodes = {};
            playlist.forEach(function (entry) {
                var ep = episodeInfo(entry);
                var key = ep ? ep.episode : entry.stream;
                if (!episodes[key] || entry === item) episodes[key] = entry;
            });
            playlist = Object.keys(episodes).map(function (key) { return episodes[key]; }).sort(function (a, b) {
                return (episodeInfo(a) || {episode: 0}).episode - (episodeInfo(b) || {episode: 0}).episode;
            });
            var data = playable(item);
            data.playlist = playlist.map(function (entry) {
                var file = playable(entry);
                if (entry.stream === item.stream) file.timeline = data.timeline;
                return file;
            });
            if (card.id && Lampa.Favorite && Lampa.Favorite.add) Lampa.Favorite.add('history', card, 100);
            Lampa.Controller.toggle(previousController);
            Lampa.Player.play(data);
            Lampa.Player.playlist(data.playlist);
            Lampa.Player.callback(function () { if (!closed) back(); });
        }

        function showFolder(items, title, back) {
            if (!items.length) {
                failure('В этом разделе пока нет видео.', function () { back(); }, back);
                return;
            }
            var menu = items.map(function (entry) {
                var view = entry.stream ? progress(entry) : null;
                return {
                    title: escape((view && view.percent >= 90 ? '✓ ' : '') + entry.title),
                    subtitle: entry.stream ? escape([progressLabel(view), filename(entry)].filter(Boolean).join(' · ')) : 'Открыть раздел',
                    entry: entry
                };
            });
            select('Umedia — ' + title, menu, function (selected) {
                if (selected.entry.stream) play(selected.entry, items, function () { showFolder(items, title, back); });
                else openEntry(selected.entry, function () { showFolder(items, title, back); });
            }, back, function (selected) {
                if (!selected.entry.stream) return;
                Lampa.Select.hide();
                var entry = selected.entry;
                var view = progress(entry);
                var redraw = function () { showFolder(items, title, back); };
                select(entry.title, [
                    {title: view.percent >= 90 ? 'Смотреть' : progressLabel(view) || 'Смотреть', action: 'play'},
                    {title: view.percent >= 90 ? 'Отметить непросмотренной' : 'Отметить просмотренной', action: 'mark'},
                    {title: 'Сбросить прогресс', subtitle: 'Общая точка просмотра в Lampa', action: 'reset'}
                ], function (action) {
                    if (action.action === 'play') play(entry, items, redraw);
                    else {
                        var percent = action.action === 'mark' && view.percent < 90 ? 95 : 0;
                        view.handler(percent, percent ? (view.duration || 0) * 0.95 : 0, percent ? view.duration || 0 : 0);
                        redraw();
                    }
                }, redraw);
            });
        }

        function openEntry(entry, back) {
            if (entry.stream) play(entry, [entry], back);
            else load(entry.folder, function (items) { showFolder(items, entry.title, back); }, back);
        }

        this.start = function () {
            var queries = titles(card);
            if (queries.length) search(queries, []);
            else manualSearch(finish);
        };
    }

    function open(card) {
        if (activeSession) activeSession.cancel();
        activeSession = new Session(card || {});
        activeSession.start();
    }

    function addButton(event) {
        if (event.type !== 'complite' || !event.data || !event.data.movie) return;
        var root = event.body;
        if (!root && event.object && event.object.activity) root = event.object.activity.render();
        if (!root) return;
        root = $(root);
        if (root.find('.view--umedia').length) return;
        var button = $('<div class="full-start__button selector view--umedia" data-subtitle="Прямой просмотр у провайдера">' +
            '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 30 36" fill="none" aria-hidden="true"><path d="M3.689 7.17c2.037 0 3.688-1.605 3.688-3.585S5.726 0 3.69 0C1.65 0 0 1.605 0 3.585S1.651 7.17 3.689 7.17Z" fill="#F18700"/><path d="M23.2 2.126v19.697c0 4.365-3.656 7.914-8.143 7.914-4.488 0-8.143-3.552-8.143-7.914V8.956a6.515 6.515 0 0 1-3.222.849 6.477 6.477 0 0 1-3.222-.85v12.868C.47 29.639 7.015 36 15.057 36c8.041 0 14.586-6.361 14.586-14.177V2.126h-6.444Z" fill="currentColor"/></svg>' +
            '<span>Смотреть в Umedia</span></div>');
        button.on('hover:enter', function () { open(event.data.movie); });
        var container = root.find('.full-start-new__buttons').first();
        if (container.length) container.append(button);
        else {
            var anchor = root.find('.view--torrent, .view--trailer').first();
            if (anchor.length) anchor.after(button);
            else root.find('.full-start__buttons').first().append(button);
        }
    }

    function init() {
        if (initialized) return;
        initialized = true;
        Lampa.Listener.follow('full', addButton);
        Lampa.Manifest.plugins = {
            type: 'video', version: '0.1.3', name: 'Umedia',
            description: 'Видеотека провайдера umedia.click',
            onContextMenu: function () { return {name: 'Смотреть в Umedia', description: 'Прямой просмотр у провайдера'}; },
            onContextLauch: open
        };
    }

    if (window.appready) init();
    else Lampa.Listener.follow('app', function (event) { if (event.type === 'ready') init(); });
}());
