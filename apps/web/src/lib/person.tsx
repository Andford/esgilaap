// Abrir la ficha de una alumna o de un empleado desde cualquier pantalla.
// <PersonLink kind="student" id={…}>Nombre</PersonLink>  →  la ficha se abre encima (PersonHost en Shell),
// con lo que el usuario tenga permiso de ver.
import type { ReactNode } from 'react';

export type PersonKind = 'student' | 'employee';
const EVT = 'esgila:person';

export function openPerson(kind: PersonKind, id: string) {
  window.dispatchEvent(new CustomEvent(EVT, { detail: { kind, id } }));
}
export function onOpenPerson(fn: (kind: PersonKind, id: string) => void) {
  const h = (e: Event) => { const d = (e as CustomEvent<{ kind: PersonKind; id: string }>).detail; fn(d.kind, d.id); };
  window.addEventListener(EVT, h); return () => window.removeEventListener(EVT, h);
}

/** Nombre que abre la ficha. Detiene el clic para no activar la fila o la tarjeta donde está. */
export function PersonLink({ kind, id, children, className }: { kind: PersonKind; id: string | null | undefined; children: ReactNode; className?: string }) {
  if (!id) return <>{children}</>;
  return <button type="button" title={kind === 'student' ? 'Ver ficha de la alumna' : 'Ver ficha del empleado'}
    className={`text-left hover:text-brand hover:underline ${className ?? ''}`}
    onClick={e => { e.stopPropagation(); e.preventDefault(); openPerson(kind, id); }}>{children}</button>;
}
