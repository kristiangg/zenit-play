/**
 * Zenit Play: Ajustes → Organizar y control parental (Android TV / Fire TV).
 * La lógica está en apps/tv/src/zenit/zenit-org.ts (window.__zenitOrg).
 */
import { useEffect, useState } from 'preact/hooks';

interface Org {
    pin?: string;
    hiddenCats: Record<string, string>;
    lockedCats: Record<string, string>;
    hiddenCh: Record<string, string>;
    lockedCh: Record<string, string>;
    mine: { id: string; name: string; items: { key: string; title: string }[] }[];
    kidsCats?: Record<string, string>;
    kidsLimit?: number;
}

interface OrgApi {
    state(): Org;
    unlocked(): boolean;
    askPin(reason?: string): Promise<boolean>;
    createPin(): Promise<boolean>;
    removePin(): Promise<boolean>;
    lockNow(): void;
    toggleHiddenCat(kind: string, id: string, name: string): Promise<void>;
    toggleLockedCat(kind: string, id: string, name: string): Promise<void>;
    toggleHiddenChannel(id: string, name: string): Promise<void>;
    toggleLockedChannel(id: string, name: string): Promise<void>;
    createMine(): Promise<void>;
    renameMine(id: string): Promise<void>;
    deleteMine(id: string): void;
    toggleInMine(mineId: string, channelId: string, title: string): void;
    moveInMine(mineId: string, key: string, delta: number): void;
    kidsOn(): boolean;
    setKids(on: boolean): Promise<boolean>;
    toggleKidsCat(kind: string, id: string, name: string): Promise<void>;
    setKidsLimit(minutes: number): Promise<void>;
}

// Tiempo al día en modo peques (igual que apps/web/src/zenit-kids-time.ts).
const KIDS_LIMITS = [0, 30, 60, 90, 120, 180];
const limitText = (m: number) =>
    !m ? 'Sin límite' : m < 60 ? `${m} min` : m % 60 ? `${Math.floor(m / 60)} h ${m % 60} min` : `${m / 60} h`;

type Kind = 'live' | 'movie' | 'series';
const KINDS: [Kind, string][] = [
    ['live', 'TV'],
    ['movie', 'Películas'],
    ['series', 'Series'],
];

const api = () => (window as unknown as { __zenitOrg?: OrgApi }).__zenitOrg;
const tvApi = () =>
    (
        window as unknown as {
            __zenitTv?: { rawCategories?(kind: Kind): Promise<{ id: string; name: string }[]> };
        }
    ).__zenitTv;

export function ZenitOrganize() {
    const org = api();
    const [, setRev] = useState(0);
    const [kind, setKind] = useState<Kind>('live');
    const [cats, setCats] = useState<{ id: string; name: string }[] | null>(null);
    const [open, setOpen] = useState<string | null>(null);
    const [kidsNote, setKidsNote] = useState('');
    useEffect(() => {
        const bump = () => setRev((n) => n + 1);
        window.addEventListener('zenit-org-changed', bump);
        return () => window.removeEventListener('zenit-org-changed', bump);
    }, []);
    useEffect(() => {
        setCats(null);
        void tvApi()
            ?.rawCategories?.(kind)
            .then(setCats)
            .catch(() => setCats([]));
    }, [kind]);
    if (!org) return <p class="muted">Disponible en la app de Android TV / Fire TV.</p>;
    const state = org.state();
    const hasPin = !!state.pin;
    const hiddenChannels = Object.entries(state.hiddenCh);
    const lockedChannels = Object.entries(state.lockedCh);
    const kidsCats = state.kidsCats ?? {};
    const kidsCount = Object.keys(kidsCats).length;
    const kids = org.kidsOn();
    return (
        <div class="source-form zenit-organize">
            <h2>Organizar y control parental</h2>
            <p class="muted">
                Se guarda en tu usuario: vale en todos tus aparatos. Con PIN, para
                cambiar algo de aquí se pide el PIN.
            </p>

            <h3>PIN parental</h3>
            <div class="zenit-choice-row">
                {hasPin ? (
                    <>
                        <span class="zenit-pin-status">
                            🔒 PIN activado{org.unlocked() ? ' · desbloqueado ahora' : ''}
                        </span>
                        <button data-focus="org:pin-change" onClick={() => void org.createPin()}>
                            Cambiar PIN
                        </button>
                        <button data-focus="org:pin-remove" onClick={() => void org.removePin()}>
                            Quitar PIN
                        </button>
                        {org.unlocked() ? (
                            <button data-focus="org:lock" onClick={() => org.lockNow()}>
                                Volver a bloquear ya
                            </button>
                        ) : null}
                    </>
                ) : (
                    <button data-focus="org:pin-create" onClick={() => void org.createPin()}>
                        Crear PIN
                    </button>
                )}
            </div>

            <h3>Modo peques</h3>
            <p class="muted">
                En la tele de los niños: solo se ven las categorías marcadas 👶 Peques (abajo), sin
                favoritos ni historial de los mayores. Se enciende solo en esta tele y para salir
                hace falta el PIN.
            </p>
            <div class="zenit-choice-row">
                {kids ? (
                    <>
                        <span class="zenit-pin-status">👶 Modo peques activado en esta tele</span>
                        <button data-focus="org:kids-off" onClick={() => void org.setKids(false)}>
                            Salir del modo peques
                        </button>
                    </>
                ) : (
                    <button
                        data-focus="org:kids-on"
                        onClick={async () => {
                            if (!kidsCount) {
                                setKidsNote('Primero marca abajo con 👶 Peques las categorías que pueden ver.');
                                return;
                            }
                            setKidsNote('');
                            await org.setKids(true);
                        }}
                    >
                        👶 Activar modo peques en esta tele
                    </button>
                )}
                <span class="muted">
                    {kidsCount ? `${kidsCount} categoría${kidsCount === 1 ? '' : 's'} para peques` : ''}
                </span>
            </div>
            {kidsNote ? <p class="muted" role="status">{kidsNote}</p> : null}
            <p class="muted">
                Tiempo al día en modo peques: al acabarse se para lo que se ve y hace falta el PIN
                para seguir. Vale para todos tus aparatos.
            </p>
            <div class="zenit-choice-row">
                {KIDS_LIMITS.map((m) => (
                    <button
                        key={m}
                        data-focus={`org:kids-limit:${m}`}
                        aria-pressed={(state.kidsLimit ?? 0) === m}
                        onClick={() => void org.setKidsLimit(m)}
                    >
                        {(state.kidsLimit ?? 0) === m ? '✓ ' : ''}
                        {limitText(m)}
                    </button>
                ))}
            </div>

            <h3>Categorías</h3>
            <div class="zenit-choice-row">
                {KINDS.map(([k, label]) => (
                    <button
                        key={k}
                        class={`tv-toggle zenit-choice${kind === k ? ' on' : ''}`}
                        aria-pressed={kind === k}
                        data-focus={`org:kind:${k}`}
                        onClick={() => setKind(k)}
                    >
                        {label}
                    </button>
                ))}
            </div>
            {cats === null ? (
                <p class="muted">Cargando categorías…</p>
            ) : (
                <ul class="zenit-org-list">
                    {cats.map((c) => {
                        const key = `${kind}:${c.id}`;
                        const hidden = key in state.hiddenCats;
                        const locked = key in state.lockedCats;
                        const forKids = key in kidsCats;
                        return (
                            <li key={key} class={hidden ? 'is-hidden' : ''}>
                                <span>
                                    {locked ? '🔒 ' : ''}
                                    {c.name}
                                    {hidden ? ' · oculta' : ''}
                                </span>
                                <button
                                    data-focus={`org:hide:${key}`}
                                    onClick={() => void org.toggleHiddenCat(kind, c.id, c.name)}
                                >
                                    {hidden ? '👁 Mostrar' : '🙈 Ocultar'}
                                </button>
                                <button
                                    data-focus={`org:lock:${key}`}
                                    onClick={() => void org.toggleLockedCat(kind, c.id, c.name)}
                                >
                                    {locked ? '🔓 Desbloquear' : '🔒 Bloquear'}
                                </button>
                                <button
                                    class={forKids ? 'zenit-choice on' : ''}
                                    data-focus={`org:kids:${key}`}
                                    onClick={() => void org.toggleKidsCat(kind, c.id, c.name)}
                                >
                                    {forKids ? '👶 Peques ✓' : '👶 Peques'}
                                </button>
                            </li>
                        );
                    })}
                </ul>
            )}

            <h3>Mis categorías (TV)</h3>
            <p class="muted">
                Para añadir canales: en TV en directo, elige un canal y pulsa «⋯ Canal».
            </p>
            <div class="zenit-choice-row">
                <button data-focus="org:mine-new" onClick={() => void org.createMine()}>
                    ＋ Nueva categoría
                </button>
            </div>
            <ul class="zenit-org-list">
                {state.mine.map((m) => (
                    <li key={m.id} class="zenit-org-mine">
                        <div class="zenit-org-row">
                            <span>
                                ★ {m.name} · {m.items.length} canal{m.items.length === 1 ? '' : 'es'}
                            </span>
                            <button
                                data-focus={`org:mine-open:${m.id}`}
                                onClick={() => setOpen(open === m.id ? null : m.id)}
                            >
                                {open === m.id ? 'Cerrar' : 'Ver canales'}
                            </button>
                            <button data-focus={`org:mine-rename:${m.id}`} onClick={() => void org.renameMine(m.id)}>
                                Cambiar nombre
                            </button>
                            <button data-focus={`org:mine-del:${m.id}`} onClick={() => org.deleteMine(m.id)}>
                                🗑 Borrar
                            </button>
                        </div>
                        {open === m.id ? (
                            <ul class="zenit-org-sublist">
                                {m.items.length ? (
                                    m.items.map((i, n) => (
                                        <li key={i.key}>
                                            <span>
                                                {String(n + 1).padStart(2, '0')} · {i.title}
                                            </span>
                                            <button
                                                data-focus={`org:up:${m.id}:${i.key}`}
                                                onClick={() => org.moveInMine(m.id, i.key, -1)}
                                            >
                                                ▲
                                            </button>
                                            <button
                                                data-focus={`org:down:${m.id}:${i.key}`}
                                                onClick={() => org.moveInMine(m.id, i.key, 1)}
                                            >
                                                ▼
                                            </button>
                                            <button
                                                data-focus={`org:rm:${m.id}:${i.key}`}
                                                onClick={() => org.toggleInMine(m.id, i.key.slice(5), i.title)}
                                            >
                                                Quitar
                                            </button>
                                        </li>
                                    ))
                                ) : (
                                    <li class="muted">Aún no tiene canales.</li>
                                )}
                            </ul>
                        ) : null}
                    </li>
                ))}
            </ul>

            {hiddenChannels.length || lockedChannels.length ? (
                <>
                    <h3>Canales ocultos o bloqueados</h3>
                    <ul class="zenit-org-list">
                        {hiddenChannels.map(([key, name]) => (
                            <li key={`h${key}`}>
                                <span>🙈 {name}</span>
                                <button
                                    data-focus={`org:ch-show:${key}`}
                                    onClick={() => void org.toggleHiddenChannel(key.slice(5), name)}
                                >
                                    👁 Mostrar
                                </button>
                            </li>
                        ))}
                        {lockedChannels.map(([key, name]) => (
                            <li key={`l${key}`}>
                                <span>🔒 {name}</span>
                                <button
                                    data-focus={`org:ch-unlock:${key}`}
                                    onClick={() => void org.toggleLockedChannel(key.slice(5), name)}
                                >
                                    🔓 Desbloquear
                                </button>
                            </li>
                        ))}
                    </ul>
                </>
            ) : null}
        </div>
    );
}
