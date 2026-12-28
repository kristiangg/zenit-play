import { useEffect, useState } from 'preact/hooks';
import {
    defaultHomeRails,
    HOME_RAIL_LABELS,
    HOME_RAILS_CHANGED,
    moveHomeRail,
    readHiddenTvHomeRails,
    readHomeRails,
    saveHomeRails,
    toggleTvHomeRail,
    type HomeRail,
} from '@iptvnator/shared/interfaces';

function readTvHomePreferences() {
    return { order: readHomeRails('tv'), hidden: readHiddenTvHomeRails() };
}

export function useTvHomeRails() {
    const [preferences, setPreferences] = useState(readTvHomePreferences);
    useEffect(() => {
        const refresh = () => setPreferences(readTvHomePreferences());
        window.addEventListener(HOME_RAILS_CHANGED, refresh);
        window.addEventListener('zenit-profiles-changed', refresh);
        return () => {
            window.removeEventListener(HOME_RAILS_CHANGED, refresh);
            window.removeEventListener('zenit-profiles-changed', refresh);
        };
    }, []);
    return preferences;
}

export function ZenitHomeSettings() {
    const { order, hidden } = useTvHomeRails();
    const [failed, setFailed] = useState(false);
    function save(next: HomeRail[]): boolean {
        const saved = saveHomeRails('tv', next);
        setFailed(!saved);
        return saved;
    }
    function move(id: HomeRail, by: -1 | 1) {
        const current = readHomeRails('tv');
        const index = current.indexOf(id);
        if (index < 0 || !current[index + by]) return;
        if (!save(moveHomeRail(current, id, by))) return;
        const key = `home-order:${id}:${by}`;
        requestAnimationFrame(() => {
            const control = document.querySelector<HTMLElement>(`[data-focus="${key}"]`);
            control?.focus();
            control?.scrollIntoView({ block: 'nearest' });
        });
    }
    return (
        <section>
            <h2>Orden de las secciones</h2>
            <ol class="zenit-home-order">
                {order.map((id, index) => (
                    <li key={id}>
                        <span>{HOME_RAIL_LABELS[id]}</span>
                        <button
                            class="zenit-home-visibility"
                            data-focus={`home-visible:${id}`}
                            aria-label={`Mostrar ${HOME_RAIL_LABELS[id]}`}
                            aria-pressed={!hidden.has(id)}
                            onClick={() => setFailed(!toggleTvHomeRail(id))}
                        >{hidden.has(id) ? 'Oculta' : 'Visible'}</button>
                        <button
                            data-focus={`home-order:${id}:-1`}
                            aria-label={`Subir ${HOME_RAIL_LABELS[id]}`}
                            aria-disabled={index === 0}
                            onClick={() => move(id, -1)}
                        >↑</button>
                        <button
                            data-focus={`home-order:${id}:1`}
                            aria-label={`Bajar ${HOME_RAIL_LABELS[id]}`}
                            aria-disabled={index === order.length - 1}
                            onClick={() => move(id, 1)}
                        >↓</button>
                    </li>
                ))}
            </ol>
            <button data-focus="home-order:reset" onClick={() => save(defaultHomeRails('tv'))}>
                Restablecer el orden
            </button>
            {failed ? <p role="alert">No se ha podido guardar el cambio.</p> : null}
        </section>
    );
}
