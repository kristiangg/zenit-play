/**
 * Zenit Play (Mac y Windows): Ajustes → Control parental → "Mis categorías y
 * canales". Lo mismo que en la tele: crear tus categorías de canales,
 * ocultar canales sueltos y bloquear canales con el PIN. Se sincroniza con
 * las teles del mismo usuario.
 *
 * Ocultar o bloquear categorías enteras y el PIN se hacen con lo que ya trae
 * la app (menú de categorías y este mismo apartado de control parental), y
 * también llegan a las teles.
 */
import {
    ChangeDetectionStrategy,
    Component,
    computed,
    OnDestroy,
    signal,
} from '@angular/core';
import {
    confirmDesktopPin,
    desktopCategories,
    desktopOrg,
    hasDesktopPin,
    saveDesktopOrg,
    setCategoryHidden,
    setCategoryLocked,
    type CatType,
    type DesktopCategory,
    type Org,
} from '../../zenit-org-desktop';
import { syncDesktop } from '../../zenit-sync-desktop';
import {
    kidsCats,
    kidsKindOf,
    kidsOnDesktop,
    setKidsDesktop,
    toggleKidsCategory,
} from '../../zenit-kids-desktop';
import { KIDS_LIMITS, limitText } from '../../zenit-kids-time';

interface Channel {
    key: string;
    title: string;
}

interface Db {
    dbGetContent?(playlistId: string, type: string): Promise<{ xtream_id: number; title: string }[]>;
}

@Component({
    selector: 'app-zenit-organize-settings',
    changeDetection: ChangeDetectionStrategy.OnPush,
    template: `
        <section class="settings-section zorg">
            <div class="settings-section__header">
                <h3>Mis categorías y canales (como en la tele)</h3>
            </div>
            <div class="settings-card">
                <p class="zorg__hint">
                    Se guarda en tu usuario: lo verás igual en la tele, el Mac y Windows.
                    "Mis categorías" salen arriba del todo en TV en directo con una ★.
                </p>

                <h4>👶 Modo peques</h4>
                <p class="zorg__hint">
                    Marca abajo con "👶 Peques" las categorías infantiles. Al activar el modo
                    peques, en este ordenador solo se ven esas categorías (sin Inicio, buscar,
                    favoritos ni historial). Para salir hace falta el PIN. Las categorías
                    marcadas valen para todos tus aparatos; el modo se pone en cada uno.
                </p>
                <div class="zorg__row">
                    @if (kidsOn()) {
                        <button type="button" class="on" (click)="kids(false)">Salir del modo peques</button>
                    } @else {
                        <button type="button" [disabled]="!kidsCount()" (click)="kids(true)">Activar modo peques</button>
                    }
                    <span class="zorg__hint">{{ kidsCount() }} categoría(s) para peques</span>
                </div>
                @if (kidsMessage()) {
                    <p class="zorg__hint">{{ kidsMessage() }}</p>
                }
                <p class="zorg__hint">
                    Tiempo al día en modo peques: al acabarse se para lo que se ve y hace falta
                    el PIN para seguir. Vale para todos tus aparatos (se cuenta en cada uno).
                </p>
                <div class="zorg__row">
                    @for (m of kidsLimits; track m) {
                        <button type="button" [class.on]="kidsLimit() === m" (click)="setKidsLimit(m)">
                            {{ limitText(m) }}
                        </button>
                    }
                </div>

                <h4>Categorías</h4>
                <p class="zorg__hint">
                    Ocultar quita la categoría de la lista. Bloquear la esconde hasta que se
                    pone el PIN (créalo arriba, en "Activar el control parental").
                </p>
                <div class="zorg__row">
                    @for (t of types; track t[0]) {
                        <button type="button" [class.on]="catType() === t[0]" (click)="loadCats(t[0])">{{ t[1] }}</button>
                    }
                </div>
                @if (catMessage()) {
                    <p class="zorg__hint">{{ catMessage() }}</p>
                }
                <div class="zorg__cats">
                    @for (c of cats(); track c.rowId) {
                        <div class="zorg__item">
                            <span>{{ c.locked ? '🔒 ' : '' }}{{ c.name }}{{ c.hidden ? ' · oculta' : '' }}</span>
                            <button type="button" [class.on]="c.hidden" [disabled]="busy()" (click)="hideCat(c)">
                                {{ c.hidden ? 'Mostrar' : 'Ocultar' }}
                            </button>
                            <button type="button" [class.on]="c.locked" [disabled]="busy()" (click)="lockCat(c)">
                                {{ c.locked ? 'Desbloquear' : 'Bloquear' }}
                            </button>
                            <button type="button" [class.on]="isKids(c)" [disabled]="busy()" (click)="kidsCat(c)">
                                {{ isKids(c) ? '✓ 👶 Peques' : '👶 Peques' }}
                            </button>
                        </div>
                    } @empty {
                        <p class="zorg__hint">Abre una vez tu lista para ver aquí sus categorías.</p>
                    }
                </div>

                <h4>Mis categorías</h4>
                <div class="zorg__row">
                    <input #nm type="text" placeholder="Nombre de la categoría nueva" (keydown.enter)="create(nm.value); nm.value = ''" />
                    <button type="button" (click)="create(nm.value); nm.value = ''">Crear</button>
                </div>
                @for (m of org().mine; track m.id) {
                    <div class="zorg__mine" [class.open]="openId() === m.id">
                        <div class="zorg__row">
                            <button type="button" class="zorg__name" (click)="openId.set(openId() === m.id ? '' : m.id)">
                                ★ {{ m.name }} <span>({{ m.items.length }})</span>
                            </button>
                            <button type="button" (click)="rename(m.id, m.name)">Renombrar</button>
                            <button type="button" (click)="remove(m.id, m.name)">Borrar</button>
                        </div>
                        @if (openId() === m.id) {
                            @for (it of m.items; track it.key; let i = $index) {
                                <div class="zorg__item">
                                    <span>{{ it.title }}</span>
                                    <button type="button" [disabled]="i === 0" (click)="move(m.id, i, -1)">▲</button>
                                    <button type="button" [disabled]="i === m.items.length - 1" (click)="move(m.id, i, 1)">▼</button>
                                    <button type="button" (click)="toggleIn(m.id, it)">Quitar</button>
                                </div>
                            } @empty {
                                <p class="zorg__hint">Vacía. Busca un canal abajo y pulsa "+ {{ m.name }}".</p>
                            }
                        }
                    </div>
                }

                <h4>Buscar canal</h4>
                <div class="zorg__row">
                    <input type="search" placeholder="Nombre del canal…" [value]="query()" (input)="search($any($event.target).value)" />
                </div>
                @if (loading()) {
                    <p class="zorg__hint">Cargando canales…</p>
                }
                @for (ch of results(); track ch.key) {
                    <div class="zorg__item">
                        <span>{{ ch.title }}</span>
                        @for (m of org().mine; track m.id) {
                            <button type="button" [class.on]="inMine(m.id, ch.key)" (click)="toggleIn(m.id, ch)">
                                {{ inMine(m.id, ch.key) ? '✓' : '+' }} {{ m.name }}
                            </button>
                        }
                        <button type="button" [class.on]="!!org().hiddenCh[ch.key]" (click)="toggle('hiddenCh', ch)">
                            {{ org().hiddenCh[ch.key] ? 'Oculto' : 'Ocultar' }}
                        </button>
                        <button type="button" [class.on]="!!org().lockedCh[ch.key]" (click)="toggle('lockedCh', ch)">
                            {{ org().lockedCh[ch.key] ? '🔒 Bloqueado' : 'Bloquear' }}
                        </button>
                    </div>
                }

                @if (hiddenList().length) {
                    <h4>Canales ocultos</h4>
                    @for (ch of hiddenList(); track ch.key) {
                        <div class="zorg__item">
                            <span>{{ ch.title }}</span>
                            <button type="button" (click)="toggle('hiddenCh', ch)">Mostrar</button>
                        </div>
                    }
                }
                @if (lockedList().length) {
                    <h4>Canales bloqueados con el PIN</h4>
                    <p class="zorg__hint">No salen en la lista mientras el control parental esté bloqueado.</p>
                    @for (ch of lockedList(); track ch.key) {
                        <div class="zorg__item">
                            <span>{{ ch.title }}</span>
                            <button type="button" (click)="toggle('lockedCh', ch)">Desbloquear</button>
                        </div>
                    }
                }
            </div>
        </section>
    `,
    styles: `
        .zorg h4 { margin: 16px 0 8px; font-weight: 600; }
        .zorg__hint { opacity: 0.75; margin: 4px 0 8px; }
        .zorg__row, .zorg__item { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; margin: 6px 0; }
        .zorg__item > span { flex: 1 1 220px; }
        .zorg__cats { max-height: 420px; overflow: auto; padding-right: 6px; }
        .zorg__mine { border-left: 3px solid transparent; padding-left: 8px; }
        .zorg__mine.open { border-left-color: #f5c451; }
        .zorg__name { font-weight: 600; }
        .zorg__name span { opacity: 0.7; font-weight: 400; }
        .zorg input {
            flex: 1 1 240px; padding: 7px 12px; border-radius: 8px; font: inherit;
            border: 1px solid rgba(128, 128, 128, 0.45); background: transparent; color: inherit;
        }
        .zorg button {
            border: 1px solid rgba(128, 128, 128, 0.45); background: transparent; color: inherit;
            border-radius: 999px; padding: 5px 12px; cursor: pointer; font: inherit;
        }
        .zorg button:disabled { opacity: 0.35; cursor: default; }
        .zorg button.on { background: #f5c451; border-color: #f5c451; color: #1b1530; font-weight: 600; }
    `,
})
export class ZenitOrganizeSettingsComponent implements OnDestroy {
    readonly org = signal<Org>(desktopOrg());
    readonly openId = signal('');
    readonly query = signal('');
    readonly loading = signal(false);
    private channels: Channel[] | null = null;
    private readonly all = signal<Channel[]>([]);

    readonly results = computed(() => {
        const q = fold(this.query().trim());
        if (q.length < 2) return [];
        return this.all()
            .filter((c) => fold(c.title).includes(q))
            .slice(0, 40);
    });
    readonly hiddenList = computed(() => list(this.org().hiddenCh));
    readonly lockedList = computed(() => list(this.org().lockedCh));

    readonly types: [CatType, string][] = [
        ['live', 'TV'],
        ['movies', 'Películas'],
        ['series', 'Series'],
    ];
    readonly catType = signal<CatType>('live');
    readonly cats = signal<DesktopCategory[]>([]);
    readonly busy = signal(false);
    readonly catMessage = signal('');

    readonly kidsOn = signal(kidsOnDesktop());
    readonly kidsLimits = KIDS_LIMITS;
    readonly limitText = limitText;
    readonly kidsLimit = computed(() => (this.org() as Org & { kidsLimit?: number }).kidsLimit ?? 0);
    readonly kidsMessage = signal('');
    readonly kidsCount = computed(() => {
        this.org();
        return Object.keys(kidsCats()).length;
    });

    private readonly onChange = () => {
        this.org.set(desktopOrg());
        this.kidsOn.set(kidsOnDesktop());
        void this.loadCats(this.catType());
    };

    constructor() {
        window.addEventListener('zenit-desktop-org-changed', this.onChange);
        void syncDesktop();
        void this.loadCats('live');
    }

    async loadCats(type: CatType): Promise<void> {
        this.catType.set(type);
        const list = await desktopCategories(type).catch(() => []);
        if (this.catType() === type) this.cats.set(list);
    }

    private async change(work: () => Promise<unknown>): Promise<void> {
        if (this.busy()) return;
        this.busy.set(true);
        this.catMessage.set('');
        try {
            if (!(await confirmDesktopPin())) return;
            await work();
            await this.loadCats(this.catType());
            void syncDesktop();
        } finally {
            this.busy.set(false);
        }
    }

    hideCat(c: DesktopCategory): Promise<void> {
        return this.change(() => setCategoryHidden(c, !c.hidden));
    }

    async lockCat(c: DesktopCategory): Promise<void> {
        if (!c.locked && !(await hasDesktopPin())) {
            this.catMessage.set('Para bloquear, primero activa el control parental arriba y crea el PIN.');
            return;
        }
        return this.change(() => setCategoryLocked(this.catType(), c, !c.locked));
    }

    isKids(c: DesktopCategory): boolean {
        this.org();
        return `${kidsKindOf(this.catType())}:${c.xtreamId}` in kidsCats();
    }

    async kidsCat(c: DesktopCategory): Promise<void> {
        if (!(await confirmDesktopPin())) return;
        toggleKidsCategory(this.catType(), c.xtreamId, c.name);
        void syncDesktop();
    }

    async setKidsLimit(minutes: number): Promise<void> {
        if (!(await confirmDesktopPin())) return;
        saveDesktopOrg((o) => {
            const org = o as Org & { kidsLimit?: number };
            if (minutes > 0) org.kidsLimit = minutes;
            else delete org.kidsLimit;
        });
        this.org.set(desktopOrg());
        void syncDesktop();
    }

    async kids(on: boolean): Promise<void> {
        this.kidsMessage.set('');
        const r = await setKidsDesktop(on);
        if (r === 'no-cats') this.kidsMessage.set('Marca antes alguna categoría con "👶 Peques".');
        else if (r === 'no-pin') this.kidsMessage.set('Hace falta un PIN para poder salir luego del modo peques.');
        this.kidsOn.set(kidsOnDesktop());
    }

    ngOnDestroy(): void {
        window.removeEventListener('zenit-desktop-org-changed', this.onChange);
    }

    async search(value: string): Promise<void> {
        this.query.set(value);
        if (this.channels || this.loading()) return;
        const api = (window as unknown as { electron?: Db }).electron;
        const pid = localStorage.getItem('family.playlistId') ?? '';
        if (!api?.dbGetContent || !pid) return;
        this.loading.set(true);
        try {
            const rows = (await api.dbGetContent(pid, 'live')) ?? [];
            this.channels = rows.map((r) => ({ key: `live:${r.xtream_id}`, title: r.title }));
            this.all.set(this.channels);
        } finally {
            this.loading.set(false);
        }
    }

    inMine(id: string, key: string): boolean {
        return !!this.org().mine.find((m) => m.id === id)?.items.some((it) => it.key === key);
    }

    create(name: string): void {
        const clean = name.trim().slice(0, 40);
        if (!clean) return;
        const id = `m${Date.now().toString(36)}`;
        saveDesktopOrg((o) => o.mine.push({ id, name: clean, items: [] }));
        this.openId.set(id);
    }

    rename(id: string, current: string): void {
        const name = prompt('Nuevo nombre', current)?.trim().slice(0, 40);
        if (!name) return;
        saveDesktopOrg((o) => {
            const m = o.mine.find((x) => x.id === id);
            if (m) m.name = name;
        });
    }

    remove(id: string, name: string): void {
        if (!confirm(`¿Borrar "${name}"? Los canales no se borran.`)) return;
        saveDesktopOrg((o) => {
            o.mine = o.mine.filter((x) => x.id !== id);
        });
    }

    toggleIn(id: string, ch: Channel): void {
        saveDesktopOrg((o) => {
            const m = o.mine.find((x) => x.id === id);
            if (!m) return;
            const i = m.items.findIndex((it) => it.key === ch.key);
            if (i >= 0) m.items.splice(i, 1);
            else m.items.push({ key: ch.key, title: ch.title });
        });
    }

    move(id: string, index: number, by: number): void {
        saveDesktopOrg((o) => {
            const m = o.mine.find((x) => x.id === id);
            if (!m) return;
            const [it] = m.items.splice(index, 1);
            m.items.splice(index + by, 0, it);
        });
    }

    async toggle(field: 'hiddenCh' | 'lockedCh', ch: Channel): Promise<void> {
        if (field === 'lockedCh' && !this.org().lockedCh[ch.key] && !(await hasDesktopPin())) {
            this.catMessage.set('Para bloquear, primero activa el control parental arriba y crea el PIN.');
            return;
        }
        if (!(await confirmDesktopPin())) return;
        saveDesktopOrg((o) => {
            if (o[field][ch.key]) delete o[field][ch.key];
            else o[field][ch.key] = ch.title;
        });
    }
}

const fold = (s: string) =>
    s
        .normalize('NFD')
        .replace(/[̀-ͯ]/g, '')
        .toLowerCase();

const list = (rec: Record<string, string>): Channel[] =>
    Object.entries(rec)
        .map(([key, title]) => ({ key, title }))
        .sort((a, b) => a.title.localeCompare(b.title));
