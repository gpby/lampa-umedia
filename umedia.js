/* Umedia for Lampa 0.4.1 — direct playback, no backend or runtime dependencies. */
(function () {
    'use strict';

    if (window.umedia_plugin) return;
    window.umedia_plugin = {version: '0.4.1'};

    var endpoint = 'https://umedia.click/modules/tv/search.php';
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

    function videoCodec(value) {
        return /hevc|h[ ._-]*265/i.test(value) ? 'HEVC' : /av1/i.test(value) ? 'AV1' :
            /avc|h[ ._-]*264/i.test(value) ? 'H.264' : /mpeg.?4|xvid/i.test(value) ? 'MPEG-4' : '';
    }

    function audioCodec(value) {
        return clean(value).split(',')[0];
    }

    function frameSize(value) {
        var size = String(value || '').match(/\b(\d{3,5})\s*[xх×*]\s*(\d{3,5})\b/i);
        return size ? size[1] + '×' + size[2] : '';
    }

    function sizeBytes(value) {
        var amount = parseFloat(String(value).replace(',', '.').replace(/\s/g, '')) || 0;
        return amount * (/гб|gb|gib/i.test(value) ? 1073741824 : /мб|mb|mib/i.test(value) ? 1048576 : /кб|kb|kib/i.test(value) ? 1024 : 1);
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
            var technical = meta('video-quality') + ' ' + meta('video-format') + ' ' + rawTitle + ' ' + stream;
            try { technical = decodeURIComponent(technical); } catch (ignore) {}
            // A DVD frame 720 pixels wide is not HD 720p.
            var quality = /2160p?|\b4k\b|uhd|3840x/i.test(technical) ? '4K' : /1080p?|fhd|1920x/i.test(technical) ? '1080p' :
                /720p|1280x/i.test(technical) ? '720p' : /480p/i.test(technical) ? '480p' : /dvd|\bsd\b/i.test(technical) ? 'SD' : 'Не указано';
            var voices = [];
            var tracks = [];
            var voiceNodes = info.querySelectorAll('[data-parsing^="voice-acting-"]');
            for (var v = 0; v < voiceNodes.length; v++) {
                var voiceKey = voiceNodes[v].getAttribute('data-parsing');
                var voiceNumber = voiceKey.match(/^voice-acting-(\d+)$/);
                if (voiceNumber && clean(voiceNodes[v].textContent)) {
                    var language = meta('voice-acting-comment-' + voiceNumber[1]);
                    var voice = clean(voiceNodes[v].textContent) + (language ? ' [' + language + ']' : '');
                    voices.push(voice);
                    tracks.push({name: voice, label: meta('voice-acting-format-' + voiceNumber[1])});
                }
            }
            result.push({
                title: clean(titleDoc.body.textContent) || 'Без названия',
                original: meta('title-original'),
                year: year ? year[0] : '',
                type: category === 'serial' || /tv_series\.png/i.test(rawTitle) ? 'tv' : (category === 'video' ? 'movie' : ''),
                kp: meta('kinopoisk-id'),
                quality: quality,
                voices: voices.length ? voices : ['Не указано'],
                tracks: tracks,
                codec: videoCodec(meta('video-format')) || 'Не указано',
                audio: tracks.map(function (track) { return audioCodec(track.label) || 'Не указано'; }),
                video: meta('video-format'),
                resolution: frameSize(meta('video-format')) || frameSize(technical),
                subtitles: meta('subtitles'),
                size: meta('size'),
                minutes: Number(meta('time-min')) || 0,
                hdr: /dolby[ ._-]*vision|\bdovi\b/i.test(technical) ? 'Dolby Vision' : /\bhdr(?:10\+?)?\b/i.test(technical) ? 'HDR' : 'Не указано',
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
        var text = filename(entry) + ' ' + entry.title;
        var match = text.match(/s(\d+)[ ._-]*e(\d+)/i) || text.match(/(?:^|[ ._-])(\d{1,3})x(\d{1,4})(?=$|[ ._-])/i);
        if (match) return {season: Number(match[1]), episode: Number(match[2])};
        match = text.match(/(?:^|[^\d])(\d{1,4})\s*[-.]?\s*(?:серия|серии|эпизод)(?:$|[\s.,_-])/i) ||
            text.match(/(?:серия|эпизод|episode|\bep)\s*[№#._-]*\s*(\d{1,4})(?=$|[^\d])/i);
        if (!match && entry.type === 'tv') match = filename(entry).match(/^(\d{1,3})(?:[ ._-]|\.[a-z]+$)/i);
        if (!match) return null;
        var path = entry.stream;
        try { path = decodeURIComponent(path); } catch (ignore) {}
        return {season: entry.season || seasonNumber(path) || 1, episode: Number(match[1])};
    }

    function seasonNumber(text) {
        var match = String(text || '').match(/(?:сезон|season)\s*[._-]*\s*(\d+)/i);
        return match ? Number(match[1]) : 0;
    }

    function progressLabel(view) {
        if (view.percent >= 90) return 'Просмотрено';
        if (view.time > 0) return 'Продолжить с ' + Lampa.Utils.secondsToTime(view.time) + ' · ' + (view.percent || 0) + '%';
        return view.percent > 0 ? 'Прогресс: ' + view.percent + '%' : '';
    }

    function SourceScreen(object) {
        var self = this;
        var card = object.movie || {};
        // Explorer fills missing fields; keep those defaults out of the canonical card/timeline identity.
        var params = $.extend({}, object, {movie: $.extend({}, card, {
            title: card.title || card.name || '', original_title: card.original_title || card.original_name || ''
        }), search: object.search || titles(card)[0] || '',
        search_one: card.title || card.name || '', search_two: card.original_title || card.original_name || ''});
        var files = new Lampa.Explorer(params);
        var filter = new Lampa.Filter(params);
        var scroll = new Lampa.Scroll({mask: true, over: true});
        var layout = files.render().addClass('umedia-source');
        var heading = $('<div class="umedia-source__title"></div>');
        filter.render().addClass('umedia-source__filters');
        scroll.body().addClass('torrent-list');
        files.appendHead(filter.render());
        files.appendHead(heading);
        files.appendFiles(scroll.render());
        scroll.minus(layout.find('.explorer__files-head'));
        var last;
        var back;
        var session = new Session(card, self, object.season);

        filter.onSearch = function (value) {
            params.search = clean(value);
            filter.render().find('.filter--search div').text(params.search).removeClass('hide');
            session.search(params.search);
        };
        filter.onBack = function () { self.start(); };
        filter.onSelect = function (type, group, item) {
            if (group.control) {
                if (group.control.action) group.control.action();
                else group.control.change(type === 'sort' ? group.value : item.value);
            }
            // Filter opens its parent menu after onSelect returns.
            setTimeout(function () { Lampa.Select.close(); self.start(); }, 10);
        };

        this.loading = function (status, onBack) {
            self.loadingBack = status ? onBack : null;
            self.activity.loader(status);
        };

        this.draw = function (title, controls, items, onSelect, onBack, onLong) {
            back = onBack;
            heading.text(title).toggleClass('hide', items.some(function (item) { return item.entry && item.entry.stream; }));
            layout.attr('aria-label', title);
            filter.set('filter', controls.filter(function (control) {
                return control.key !== 'sort' && (control.action || control.values && control.values.length);
            }).map(function (control) {
                return {title: control.title, subtitle: escape(control.value), stype: control.key, control: control,
                    items: control.values && control.values.map(function (value) {
                        return {title: escape(value.title), value: value.value, selected: value.value === control.selected};
                    })};
            }));
            var sorting = controls.filter(function (control) { return control.key === 'sort'; })[0];
            filter.set('sort', sorting ? sorting.values.map(function (value) {
                return {title: value.title, value: value.value, control: sorting, selected: value.value === sorting.selected};
            }) : []);
            filter.chosen('sort', sorting ? [sorting.value] : []);
            filter.chosen('filter', controls.filter(function (control) {
                return control.key !== 'sort' && control.values && control.values.length > 1 && control.value && control.value !== 'Все' && control.value !== 'Не указано';
            }).map(function (control) { return escape(control.title + ': ' + control.value); }));
            scroll.clear();
            items.forEach(function (item, index) {
                var row = $('<div class="torrent-item selector umedia-source__row"><div class="torrent-item__title umedia-source__row-title"></div><div class="umedia-source__row-subtitle"><div class="torrent-item__ffprobe"></div><div class="torrent-item__details"><div class="torrent-item__tracker"></div></div></div></div>');
                // Session supplies escaped text, never provider HTML.
                row.find('.torrent-item__title').html(item.title);
                var badges = row.find('.torrent-item__ffprobe');
                function badge(value, type, detail) {
                    if (value && value !== 'Не указано') badges.append($('<div></div>').addClass(type).text(value).attr('title', detail || value));
                }
                var entry = item.entry;
                if (entry && entry.stream) {
                    var ep = episodeInfo(entry);
                    if (ep) {
                        var serial = $('<div class="m-general"><div></div><div></div></div>');
                        serial.children().eq(0).text('S' + ep.season);
                        serial.children().eq(1).text('E' + ep.episode);
                        badges.append(serial);
                    }
                    badge({'1080p': 'FHD', '720p': 'HD'}[entry.quality] || entry.quality, 'm-resolution');
                    badge(entry.resolution, 'm-resolution');
                    badge(entry.hdr, 'm-resolution');
                    badge(entry.codec, 'm-video', entry.video);
                    (entry.tracks || []).forEach(function (track) {
                        var name = track.name.replace('Дублированный перевод', 'Дубляж').replace('Профессиональный многоголосый', 'Многоголосый').replace('Профессиональный одноголосый', 'Одноголосый');
                        var channels = track.label.match(/(\d+)\s*ch/i);
                        var layout = channels && ({1: '1.0', 2: '2.0', 6: '5.1', 8: '7.1'}[channels[1]] || channels[1] + ' ch');
                        badge([name, audioCodec(track.label), layout].filter(Boolean).join(' · '), 'm-audio', track.name + ' · ' + track.label);
                    });
                    badge(entry.subtitles, 'm-subtitle');
                    if (entry.size) row.find('.torrent-item__details').append($('<div class="torrent-item__size"></div>').text(entry.size));
                }
                row.find('.torrent-item__tracker').html(item.subtitle || '');
                if (item.view && Lampa.Timeline.render) row.append(Lampa.Timeline.render(item.view));
                row.attr('data-umedia-index', index).data('umedia_key', item.entry ? item.entry.stream || item.entry.folder : item.action);
                row.on('hover:focus', function () { last = row.data('umedia_key'); scroll.update(row, true); });
                row.on('hover:enter', function () { onSelect(item); });
                if (onLong) row.on('hover:long', function () { onLong(item); });
                scroll.append(row);
            });
            if (!items.length) scroll.append(filter.empty());
            self.start();
        };
        this.create = function () { session.start(); return layout; };
        this.render = function () { return layout; };
        this.start = function () {
            if (Lampa.Activity.active().activity !== self.activity) return;
            if (Lampa.Modal.opened && Lampa.Modal.opened()) return;
            if (Lampa.Background) Lampa.Background.immediately(Lampa.Utils.cardImgBackground(card));
            Lampa.Controller.add('content', {
                toggle: function () {
                    Lampa.Controller.collectionSet(scroll.render(), layout);
                    var target = scroll.render().find('.selector').filter(function () { return $(this).data('umedia_key') === last; }).first();
                    Lampa.Controller.collectionFocus(target.length ? target : false, scroll.render());
                },
                up: function () { if (Navigator.canmove('up')) Navigator.move('up'); else Lampa.Controller.toggle('head'); },
                down: function () { Navigator.move('down'); },
                right: function () { if (Navigator.canmove('right')) Navigator.move('right'); else filter.show('Фильтр', 'filter'); },
                left: function () { if (Navigator.canmove('left')) Navigator.move('left'); else files.toggle(); },
                back: function () { if (self.loadingBack) self.loadingBack(); else if (back) back(); else Lampa.Activity.backward(); }
            });
            Lampa.Controller.toggle('content');
        };
        this.stop = function () {};
        this.destroy = function () { session.cancel(); filter.destroy(); scroll.destroy(); files.destroy(); };
    }

    function Session(card, screen, requestedSeason) {
        var closed = false;
        var request;
        var loading = false;
        var generation = 0;
        var lastQuery = titles(card)[0] || '';
        var resultYear = '';
        function emptyFilters() { return {year: '', quality: '', voices: '', hdr: '', codec: '', audio: ''}; }
        var fileFilters = emptyFilters();
        var fileSort = 'default';
        var matches = [];
        var previousController = 'content';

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
            Lampa.Activity.backward();
        }

        this.cancel = function () { closed = true; abort(); closeLoading(); };

        function closeLoading() {
            if (loading) {
                loading = false;
                screen.loading(false);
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
            screen.loading(true, function () {
                abort();
                closeLoading();
                back();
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
                    resultYear = '';
                    search([lastQuery], []);
                }
            });
        }

        this.search = function (value) {
            value = clean(value);
            if (value.length < 2) { Lampa.Noty.show('Введите хотя бы два символа.'); screen.start(); return; }
            lastQuery = value.substring(0, 100);
            resultYear = '';
            fileFilters = emptyFilters();
            search([lastQuery], []);
        };

        function values(entry, key) {
            var value = entry[key];
            return Array.isArray(value) ? value : [value || 'Не указано'];
        }

        function controlsFor(items, keys, state, redraw) {
            var labels = {year: 'Год', quality: 'Качество', voices: 'Перевод', hdr: 'HDR', codec: 'Видеокодек', audio: 'Аудиокодек'};
            return keys.map(function (key) {
                var choices = [];
                items.forEach(function (entry) {
                    values(entry, key).forEach(function (value) { if (choices.indexOf(value) === -1) choices.push(value); });
                });
                choices.sort();
                var options = choices.map(function (value) { return {title: value, value: value}; });
                if (options.length > 1) options.unshift({title: 'Все', value: ''});
                return {key: key, title: labels[key], value: state[key] || (choices.length === 1 ? choices[0] : 'Все'),
                    selected: state[key], values: options,
                    change: function (value) { state[key] = value; redraw(); }};
            });
        }

        function showResults(items) {
            var sorted = items.filter(function (entry) { return !resultYear || values(entry, 'year')[0] === resultYear; })
                .sort(function (a, b) { return rank(b, card) - rank(a, card); });
            var menu = sorted.map(function (item) {
                var details = [item.year || 'год не указан', item.type === 'tv' ? 'сериал' : (item.type === 'movie' ? 'фильм' : '')];
                if (item.original && normalize(item.original) !== normalize(item.title)) details.push(item.original);
                if (item.year && cardYear(card) && item.year !== cardYear(card)) details.push('год отличается от карточки');
                if (item.type && item.type !== cardType(card)) details.push('тип отличается от карточки');
                return {title: escape(item.title), subtitle: escape(details.filter(Boolean).join(' · ')), entry: item};
            });
            menu.push({title: 'Изменить поиск', subtitle: escape('Запрос: ' + lastQuery), action: 'search'});
            var yearState = {year: resultYear};
            var controls = controlsFor(items, ['year'], yearState, function () { resultYear = yearState.year; showResults(items); });
            controls.unshift({key: 'query', title: 'Поиск', value: lastQuery, action: function () { manualSearch(function () { showResults(items); }); }});
            screen.draw(sorted.length ? 'Umedia — выберите совпадение' : 'Umedia — ничего не найдено', controls, menu, function (item) {
                if (item.action === 'search') manualSearch(function () { showResults(items); });
                else {
                    fileFilters = emptyFilters();
                    openEntry(item.entry, function () { showResults(items); });
                }
            }, finish);
        }

        function resolve(items) {
            matches = items;
            var kp = clean(card.kinopoisk_id || card.kp_id);
            var exact = items.filter(function (entry) { return kp && entry.kp === kp; });
            if (exact.length !== 1) exact = items.filter(function (entry) {
                return cardYear(card) && entry.year === cardYear(card) && entry.type === cardType(card) &&
                    titles(card).map(normalize).some(function (name) {
                        return name === normalize(entry.title) || name === normalize(entry.original);
                    });
            });
            // Only a unique title/year/type or provider ID can skip the matching screen.
            if (exact.length === 1) openEntry(exact[0], finish);
            else showResults(items);
        }

        function search(queries, collected) {
            if (!queries.length) { resolve(collected); return; }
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
            function edition(entry) {
                var match = normalize(filename(entry)).match(/расширенн|режиссер|театрал|extended|director|theatrical|final cut|imax/);
                return match ? match[0] : '';
            }
            function playable(entry) {
                var name = filename(entry);
                var ep = episodeInfo(entry);
                var view = progress(entry);
                var data = {
                    url: entry.stream,
                    title: name.replace(/\.(mkv|mp4|avi|m4v|mov|ts|m3u8)$/i, ''),
                    subtitle: progressLabel(view),
                    movie: card,
                    timeline: view,
                    translate: {tracks: entry.tracks || []}
                };
                if (ep) { data.season = ep.season; data.episode = ep.episode; }
                else if (cardType(card) !== 'tv') {
                    var quality = {};
                    siblings.forEach(function (other) {
                        // Different cuts are separate files: their timecodes are not interchangeable.
                        if (!other.stream || other !== entry && (!entry.minutes || !other.minutes ||
                            Math.abs(entry.minutes - other.minutes) > 1 || edition(entry) !== edition(other) ||
                            entry.year !== other.year || normalize(entry.title) !== normalize(other.title))) return;
                        var label = {'4K': '2160p', SD: 'SD'}[other.quality] || other.quality;
                        if (label === 'Не указано') return;
                        // Like online_mod: avoid Lampa overriding the explicitly selected file with its global default.
                        var key = '\u200b' + label;
                        if (quality[key] && other !== entry) return;
                        quality[key] = {url: other.stream, label: escape((other.voices || []).join(' / ') +
                            (other.hdr !== 'Не указано' ? ' · ' + other.hdr : '')),
                            trigger: function () {
                                data.translate = {tracks: other.tracks || []};
                                if (Lampa.PlayerPanel && Lampa.PlayerPanel.setTranslate) Lampa.PlayerPanel.setTranslate(data.translate);
                            }};
                    });
                    if (Object.keys(quality).length > 1) data.quality = quality;
                }
                return data;
            }
            // A movie's different encodes are alternatives, never an auto-next playlist.
            var series = episode || cardType(card) === 'tv' || item.type === 'tv';
            var playlist = series ? siblings.filter(function (entry) {
                var ep = episodeInfo(entry);
                return entry.stream && (!episode || !ep || ep.season === episode.season);
            }) : [item];
            var episodes = {};
            playlist.forEach(function (entry) {
                var ep = episodeInfo(entry);
                var key = ep ? ep.episode : entry.stream;
                if (!episodes[key] || entry === item) episodes[key] = entry;
            });
            playlist = Object.keys(episodes).map(function (key) { return episodes[key]; }).sort(function (a, b) {
                var first = episodeInfo(a), second = episodeInfo(b);
                return first && second ? first.episode - second.episode : siblings.indexOf(a) - siblings.indexOf(b);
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

        function showFolder(items, title, back, seasons, currentSeason) {
            if (!items.length) {
                failure('В этом разделе пока нет видео.', function () { back(); }, back);
                return;
            }
            currentSeason = currentSeason || requestedSeason || 1;
            items.forEach(function (entry) { if (entry.stream) entry.season = currentSeason; });
            Object.keys(fileFilters).forEach(function (key) {
                if (fileFilters[key] && !items.some(function (entry) { return values(entry, key).indexOf(fileFilters[key]) !== -1; })) fileFilters[key] = '';
            });
            var visible = items.filter(function (entry) {
                return !entry.stream || Object.keys(fileFilters).every(function (key) {
                    return !fileFilters[key] || values(entry, key).indexOf(fileFilters[key]) !== -1;
                });
            });
            var qualityOrder = {'4K': 2160, '1080p': 1080, '720p': 720, '480p': 480, SD: 360};
            if (fileSort !== 'default') visible.sort(function (a, b) {
                if (fileSort === 'quality') return (qualityOrder[b.quality] || 0) - (qualityOrder[a.quality] || 0);
                if (fileSort === 'size') return sizeBytes(b.size) - sizeBytes(a.size);
                return a.title.localeCompare(b.title);
            });
            var redraw = function () { showFolder(items, title, back, seasons, currentSeason); };
            var menu = visible.map(function (entry) {
                var view = entry.stream ? progress(entry) : null;
                var ep = entry.stream ? episodeInfo(entry) : null;
                var video = clean((entry.video || '').replace(/\b\d{3,5}\s*[xх×*]\s*\d{3,5}\b/gi, '').replace(/,\s*,/g, ',').replace(/^[,\s]+|[,\s]+$/g, ''));
                var details = [view ? progressLabel(view) : '', 'UNET', entry.year, entry.minutes ? entry.minutes + ' мин.' : '', video];
                if (!entry.stream) details.push('Открыть раздел');
                return {
                    title: escape((view && view.percent >= 90 ? '✓ ' : '') + (ep ? 'Серия ' + ep.episode : filename(entry).replace(/\.(mkv|mp4|avi|m4v|mov|ts|m3u8)$/i, '') || entry.title)),
                    subtitle: escape(details.filter(Boolean).join(' · ')),
                    view: view,
                    entry: entry
                };
            });
            var controls = controlsFor(items, ['year', 'quality', 'voices', 'hdr', 'codec', 'audio'], fileFilters, redraw);
            var sorts = [{title: 'По умолчанию', value: 'default'}, {title: 'Качеству', value: 'quality'},
                {title: 'Размеру', value: 'size'}, {title: 'Названию', value: 'title'}];
            controls.push({key: 'sort', value: sorts.filter(function (sort) { return sort.value === fileSort; })[0].title,
                selected: fileSort, values: sorts, change: function (value) { fileSort = value; redraw(); }});
            controls.push({key: 'reset', title: 'Сбросить фильтры', action: function () { fileFilters = emptyFilters(); fileSort = 'default'; redraw(); }});
            if (matches.length) controls.push({key: 'match', title: 'Выбрать другое совпадение', action: function () { showResults(matches); }});
            if (cardType(card) === 'tv' || items.some(function (entry) { return entry.type === 'tv' || episodeInfo(entry); })) {
                var choices = (seasons || []).map(function (entry, index) { return {title: entry.title, value: index}; });
                controls.unshift({key: 'season', title: 'Сезон', value: currentSeason, selected: (seasons || []).map(function (entry) { return seasonNumber(entry.title); }).indexOf(currentSeason),
                    values: choices, change: function (index) { openEntry(seasons[index], back, seasons, seasonNumber(seasons[index].title)); }});
            }
            var heading = 'Umedia — ' + title;
            if (controls[0] && controls[0].key === 'season' && !seasonNumber(title)) heading += ' · Сезон ' + currentSeason;
            screen.draw(heading, controls, menu, function (selected) {
                if (selected.entry.stream) play(selected.entry, visible, redraw);
                else openEntry(selected.entry, redraw);
            }, back, function (selected) {
                if (!selected.entry.stream) return;
                var entry = selected.entry;
                var view = progress(entry);
                select(entry.title, [
                    {title: view.percent >= 90 ? 'Смотреть' : progressLabel(view) || 'Смотреть', action: 'play'},
                    {title: view.percent >= 90 ? 'Отметить непросмотренной' : 'Отметить просмотренной', action: 'mark'},
                    {title: 'Сбросить прогресс', subtitle: 'Общая точка просмотра в Lampa', action: 'reset'}
                ], function (action) {
                    if (action.action === 'play') play(entry, visible, redraw);
                    else {
                        var percent = action.action === 'mark' && view.percent < 90 ? 95 : 0;
                        view.handler(percent, percent ? (view.duration || 0) * 0.95 : 0, percent ? view.duration || 0 : 0);
                        redraw();
                    }
                }, redraw);
            });
        }

        function openEntry(entry, back, seasons, currentSeason) {
            if (entry.stream) showFolder([entry], entry.title, back, seasons, currentSeason);
            else load(entry.folder, function (items) {
                var groups = items.filter(function (item) { return item.folder && seasonNumber(item.title); });
                if (groups.length && groups.length === items.length) {
                    var selected = groups.filter(function (item) { return seasonNumber(item.title) === requestedSeason; })[0] || groups[0];
                    openEntry(selected, back, groups, seasonNumber(selected.title));
                }
                else showFolder(items, entry.title, back, seasons, currentSeason || seasonNumber(entry.title));
            }, back);
        }

        this.start = function () {
            var queries = titles(card);
            if (queries.length) search(queries, []);
            else manualSearch(finish);
        };
    }

    function open(card, context) {
        Lampa.Activity.push({component: 'umedia_source', title: 'Umedia', url: '', movie: card || {}, season: context && context.season, page: 1});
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
        button.on('hover:enter', function (e, context) { open(event.data.movie, context); });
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
        Lampa.Component.add('umedia_source', SourceScreen);
        Lampa.Listener.follow('full', addButton);
        Lampa.Manifest.plugins = {
            type: 'video', version: '0.4.1', name: 'Umedia',
            description: 'Видеотека провайдера umedia.click',
            onContextMenu: function () { return {name: 'Смотреть в Umedia', description: 'Прямой просмотр у провайдера'}; },
            onContextLauch: open
        };
    }

    if (window.appready) init();
    else Lampa.Listener.follow('app', function (event) { if (event.type === 'ready') init(); });
}());
