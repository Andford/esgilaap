declare const __BUILD__: string;
import { useEffect, useMemo, useRef, useState } from 'react';
import { usePersisted } from '../lib/usePersisted';
import { useAuth } from '../lib/auth';
import { usePrefs } from '../lib/prefs';
import Employees from './Employees';
import Companies from './Companies';
import Attendance from './Attendance';
import Payroll from './Payroll';
import Cash from './Cash';
import Warmup from './Warmup';
import Users from './Users';
import CoachCalendar from './CoachCalendar';
import Students from './Students';
import FollowUp from './FollowUp';
import Billing from './Billing';
import Caja from './Caja';
import Expenses from './Expenses';
import Reports from './Reports';
import TeacherClasses from './TeacherClasses';
import Inventory from './Inventory';
import Home from './Home';
import Announcements from './Announcements';
import Chats from './Chats';
import { useUnread } from '../lib/unread';
import { StudentCardById } from './Students';
import { EmployeeCardById } from './Employees';
import { onOpenPerson, type PersonKind } from '../lib/person';
import Feedback from './Feedback';
import Settings from './Settings';
import ProfilePanel, { Avatar } from './ProfilePanel';
import { Icon, type IconName } from './icons';
import { Dropdown } from './ui';
import { ProductCatalog } from './Billing';
import { GlobalSearch, MenuSearch, type NavEntry } from './Search';

type A = ReturnType<typeof useAuth>;
interface Sec { key: string; label: string; visible: (a: A) => boolean; el: (ctx: { nav: Mod[] }) => JSX.Element }
interface Mod { key: string; label: string; icon: IconName; group: string; admin?: boolean; keywords?: string; sections: Sec[] }
const ALWAYS = () => true;
const seeStudents = (a: A) => ['view', 'edit', 'create', 'configure'].some(x => a.can('students', x)) || ['view', 'edit', 'configure'].some(x => a.can('billing', x));
const one = (key: string, label: string, visible: (a: A) => boolean, el: Sec['el']): Sec[] => [{ key, label, visible, el }];
export const MODULES: Mod[] = [
  { key: 'inicio', label: 'Inicio', icon: 'home', group: 'General', keywords: 'pendientes resumen tablero', sections: one('inicio', 'Inicio', ALWAYS, ({ nav }) => <Home modules={nav} />) },
  { key: 'calendario', label: 'Calendario', icon: 'calendar', group: 'General', keywords: 'eventos coaches horarios calentamiento planeaciones', sections: one('calendario', 'Calendario', ALWAYS, () => <CoachCalendar />) },
  { key: 'comunicacion', label: 'Comunicación', icon: 'chat', group: 'General', keywords: 'mensajes avisos', sections: [
    { key: 'anuncios', label: 'Anuncios', visible: ALWAYS, el: () => <Announcements /> },
    { key: 'chats', label: 'Chats', visible: ALWAYS, el: () => <Chats /> },
    { key: 'quejas', label: 'Buzón de papás', visible: ALWAYS, el: () => <Feedback /> }] },
  { key: 'alumnas', label: 'Alumnas', icon: 'gymnast', group: 'Alumnas', keywords: 'niñas clientes ficha', sections: one('alumnas', 'Alumnas', seeStudents, () => <Students />) },
  { key: 'caja', label: 'Caja', icon: 'register', group: 'Alumnas', keywords: 'ventas cobros recibos', sections: one('caja', 'Caja', a => ['view', 'edit', 'configure'].some(x => a.can('cashbox', x)), () => <Caja />) },
  { key: 'cobranza', label: 'Planes y precios', icon: 'card', group: 'Alumnas', keywords: 'cobranza mensualidades colegiaturas', sections: one('cobranza', 'Planes y precios', a => ['view', 'edit', 'configure'].some(x => a.can('billing', x)), () => <Billing />) },
  { key: 'productos', label: 'Productos e inventario', icon: 'box', group: 'Alumnas', keywords: 'leotardos tienda stock tallas', sections: [
    { key: 'inventario', label: 'Inventario', visible: a => a.can('billing') || a.can('cashbox', 'configure'), el: () => <Inventory /> },
    { key: 'catalogo', label: 'Catálogo y precios', visible: a => a.can('billing'), el: () => <ProductCatalog /> }] },
  { key: 'empleados', label: 'Empleados', icon: 'users', group: 'Personal', keywords: 'personal expedientes coaches maestros préstamos', sections: one('empleados', 'Empleados', a => a.can('employees') || a.headCoachOf.length > 0, () => <Employees />) },
  { key: 'asistencia', label: 'Asistencia del personal', icon: 'clock', group: 'Personal', keywords: 'checador retardos faltas', sections: [
    { key: 'checador', label: 'Checador', visible: a => a.can('payroll_hours'), el: () => <Attendance /> },
    { key: 'maestros', label: 'Clases de maestros', visible: a => a.can('payroll_hours') || a.can('students', 'configure'), el: () => <TeacherClasses /> }] },
  { key: 'nomina', label: 'Nómina', icon: 'receipt', group: 'Personal', keywords: 'pago quincena semana sueldo', sections: [
    { key: 'nomina', label: 'Nómina', visible: ALWAYS, el: () => <Payroll /> },
    { key: 'efectivo', label: 'Calculadora de efectivo', visible: a => a.can('cash'), el: () => <Cash /> }] },
  { key: 'seguimiento', label: 'Seguimiento', icon: 'chart', group: 'Personal', keywords: 'indicadores calificación desempeño uniforme', sections: one('seguimiento', 'Seguimiento', ALWAYS, () => <FollowUp />) },
  { key: 'reportes', label: 'Reportes y gastos', icon: 'bars', group: 'Reportes', keywords: 'finanzas utilidad junta', sections: [
    { key: 'reportes', label: 'Reportes', visible: a => a.can('reports_financial') || a.can('reports_shared'), el: () => <Reports /> },
    { key: 'gastos', label: 'Gastos y utilidad', visible: a => ['view', 'edit', 'configure'].some(x => a.can('expenses', x)), el: () => <Expenses /> }] },
  // Configuración: van escondidas en el engrane de arriba
  { key: 'empresas', label: 'Empresas y sucursales', icon: 'building', group: 'Configuración', admin: true, keywords: 'calendario de pago departamentos', sections: one('empresas', 'Empresas', a => a.can('companies'), () => <Companies />) },
  { key: 'config', label: 'Configuración general', icon: 'gear', group: 'Configuración', admin: true, sections: one('config', 'Configuración', a => a.can('settings'), () => <Settings />) },
  { key: 'usuarios', label: 'Usuarios y permisos', icon: 'lock', group: 'Configuración', admin: true, keywords: 'accesos cuentas', sections: one('usuarios', 'Usuarios', a => a.can('users'), () => <Users />) },
];
const GROUPS = ['General', 'Alumnas', 'Personal', 'Reportes'];
// Nombres viejos de módulos (enlaces guardados, botones de otras pantallas) → módulo:sección nuevos
const LEGACY: Record<string, string> = { anuncios: 'comunicacion:anuncios', chats: 'comunicacion:chats', quejas: 'comunicacion:quejas', inventario: 'productos:inventario',
  maestros: 'asistencia:maestros', efectivo: 'nomina:efectivo', gastos: 'reportes:gastos', coaches: 'calendario', calentamiento: 'calendario' };
// Pestañas internas que también se encuentran con el buscador: [etiqueta, módulo:sección, llave guardada, valor, palabras clave]
const TABS: [string, string, string, string, string?][] = [
  ['Pase de lista', 'alumnas', 'alumnas.tab', 'lista', 'asistencia alumnas palomita'], ['Asistencia semanal de alumnas', 'alumnas', 'alumnas.tab', 'semana'],
  ['Lista de alumnas', 'alumnas', 'alumnas.tab', 'alumnas', 'bajas activas'], ['Prospectos (embudo)', 'alumnas', 'alumnas.tab', 'embudo', 'crm clase muestra seguimiento llamar'],
  ['Grupos por disciplina', 'alumnas', 'alumnas.tab', 'clases', 'grupos clases horarios cupo eliminar carpetas'], ['Importar listas de EVO', 'alumnas', 'alumnas.tab', 'importar'],
  ['Importar bajas, prospectos y activas', 'alumnas', 'alumnas.tab', 'bajas', 'depurar evo'],
  ['Cobrar / nueva venta', 'caja', 'caja.tab', 'cobrar', 'venta cobro'], ['Hoy · flujo de caja', 'caja', 'caja.tab', 'hoy', 'corte cierre comprobantes'],
  ['Adeudos', 'caja', 'caja.tab', 'adeudos', 'deudas deben morosos'], ['Avisos de pago', 'caja', 'caja.tab', 'avisos', 'whatsapp recordatorio'],
  ['Conciliación bancaria', 'caja', 'caja.tab', 'conciliacion', 'banco estado de cuenta depósitos'], ['Terminales de tarjeta', 'caja', 'caja.tab', 'terminales', 'santander getnet'],
  ['Importar historial de ventas de EVO', 'caja', 'caja.tab', 'importar'],
  ['Tabla de precios', 'cobranza', 'cobranza.tab', 'tabla'], ['Planes por disciplina', 'cobranza', 'cobranza.tab', 'planes', 'disciplinas horas'],
  ['Reglas de cobro', 'cobranza', 'cobranza.tab', 'reglas', 'pronto pago recargos anualidad formas de pago hermanos descuento mes parcial'],
  ['Existencias', 'productos:inventario', 'inv.tab', 'existencias'], ['Registrar entrada de productos', 'productos:inventario', 'inv.tab', 'entrada', 'compra'],
  ['Conteo mensual de inventario', 'productos:inventario', 'inv.tab', 'conteo'], ['Movimientos de inventario', 'productos:inventario', 'inv.tab', 'movimientos', 'merma ajuste'],
  ['Subir checador', 'asistencia:checador', 'asistencia:tab', 'subir'], ['Revisar checadas', 'asistencia:checador', 'asistencia:tab', 'revisar', 'retardos'],
  ['Llegada de maestros a clases', 'asistencia:maestros', 'maestros.tab', 'llegadas'], ['Quién da cada clase', 'asistencia:maestros', 'maestros.tab', 'asignacion'],
  ['Suplencias y días sin clase', 'asistencia:maestros', 'maestros.tab', 'cambios'],
  ['Nómina quincenal', 'nomina:nomina', 'nomina.tab', 'quincenal'], ['Nómina semanal', 'nomina:nomina', 'nomina.tab', 'semanal'], ['Mi nómina', 'nomina:nomina', 'nomina.tab', 'mia', 'recibo mi pago'],
  ['Junta mensual', 'reportes:reportes', 'reportes.tab', 'junta'], ['Altas y bajas', 'reportes:reportes', 'reportes.tab', 'alumnas'], ['Ocupación de grupos', 'reportes:reportes', 'reportes.tab', 'grupos'],
  ['Reporte de prospectos', 'reportes:reportes', 'reportes.tab', 'prospectos'], ['Punto de equilibrio', 'reportes:reportes', 'reportes.tab', 'resumen'],
  ['Gastos del mes', 'reportes:gastos', 'gastos.tab', 'gastos'], ['Utilidad por producto', 'reportes:gastos', 'gastos.tab', 'productos'], ['Gastos por evento', 'reportes:gastos', 'gastos.tab', 'eventos'],
  ['Eventos del calendario', 'calendario', 'calendario:tab', 'eventos'], ['Calendario de coaches', 'calendario', 'calendario:tab', 'calendario'],
  ['Calentamiento activo', 'calendario', 'calendario:tab', 'calentamiento'], ['Planeaciones', 'calendario', 'calendario:tab', 'planeaciones'],
  ['Calificar el día', 'seguimiento', 'seguimiento.tab', 'dia'], ['Resumen de seguimiento', 'seguimiento', 'seguimiento.tab', 'mes'],
];

export default function Shell() {
  const auth = useAuth(); const { prefs, set } = usePrefs();
  const [active, setActive] = usePersisted<string>('modulo', 'inicio');
  const [secs, setSecs] = usePersisted<Record<string, string>>('secciones', {});
  const [nonce, setNonce] = useState(0);
  const [open, setOpen] = useState(false); const [gear, setGear] = useState(false); const [profile, setProfile] = useState(false);
  const go = (dest: string) => {
    const [m, sec] = (LEGACY[dest] ?? dest).split(':');
    if (sec) setSecs(x => ({ ...x, [m]: sec }));
    setActive(m); setNonce(n => n + 1); setOpen(false); setGear(false);
  };
  const goRef = useRef(go); goRef.current = go;
  useEffect(() => { if (LEGACY[active]) goRef.current(active); }, [active]);
  useEffect(() => { const h = (e: Event) => goRef.current((e as CustomEvent<string>).detail); window.addEventListener('esgila:go', h); return () => window.removeEventListener('esgila:go', h); }, []);
  // Fichas abiertas desde cualquier pantalla (clic en un nombre)
  const [person, setPerson] = useState<{ kind: PersonKind; id: string } | null>(null);
  useEffect(() => onOpenPerson((kind, id) => setPerson({ kind, id })), []);
  const all = MODULES.map(m => ({ ...m, sections: m.sections.filter(s => s.visible(auth)) })).filter(m => m.sections.length);
  const unread = useUnread(auth.user?.status === 'active');
  const secBadge = (k: string) => k === 'chats' ? unread.chats : k === 'anuncios' ? unread.anuncios : 0;
  const badge = (k: string) => k === 'comunicacion' ? unread.chats + unread.anuncios : k === 'calendario' ? unread.calendario : 0;
  const total = unread.chats + unread.anuncios + unread.calendario;
  useEffect(() => {
    document.title = total ? `(${total}) ESGILA` : 'ESGILA';
    const n = navigator as Navigator & { setAppBadge?: (n: number) => Promise<void>; clearAppBadge?: () => Promise<void> };
    (total ? n.setAppBadge?.(total) : n.clearAppBadge?.())?.catch(() => { /* sin soporte */ });
  }, [total]);
  const nav = all.filter(m => !m.admin && !prefs.menuHidden.includes(m.key));
  const adminMods = all.filter(m => m.admin);
  const current = all.find(m => m.key === active) ?? nav[0] ?? all[0];
  const curSec = current?.sections.find(s => s.key === secs[current.key]) ?? current?.sections[0];
  useEffect(() => { if (current?.key === 'calendario' && unread.calendario) unread.markSeen('calendario'); }, [current?.key, unread.calendario]); // eslint-disable-line react-hooks/exhaustive-deps
  const showAll = auth.user?.role === 'director' || auth.grants.some(g => g.company_id === null) || auth.companies.length > 1;
  const compact = prefs.compactMenu;
  const ordered = prefs.menuMode === 'personal' && prefs.menuOrder.length
    ? [...nav].sort((a, b) => (prefs.menuOrder.indexOf(a.key) + 1 || 99) - (prefs.menuOrder.indexOf(b.key) + 1 || 99)) : nav;
  // Índice para los buscadores: módulos, secciones y pestañas internas que esta persona puede ver
  const entries: NavEntry[] = useMemo(() => {
    const out: NavEntry[] = [];
    for (const m of all) {
      out.push({ id: m.key, label: m.label, path: m.admin ? 'Configuración' : m.group, icon: m.icon, keywords: m.keywords, go: () => go(m.key) });
      if (m.sections.length > 1) for (const s of m.sections) out.push({ id: `${m.key}:${s.key}`, label: s.label, path: m.label, icon: m.icon, go: () => go(`${m.key}:${s.key}`) });
    }
    for (const [label, dest, store, value, kw] of TABS) {
      const [mk, sk] = dest.split(':'); const m = all.find(x => x.key === mk); if (!m || (sk && !m.sections.some(s => s.key === sk))) continue;
      out.push({ id: `t:${store}:${value}`, label, path: m.label, icon: m.icon, keywords: kw, go: () => { try { localStorage.setItem(`esgila:${store}`, JSON.stringify(value)); } catch { /* */ } go(dest); } });
    }
    return out;
  }, [all.map(m => `${m.key}${m.sections.length}`).join(), auth.grants.length]); // eslint-disable-line react-hooks/exhaustive-deps

  const item = (m: Mod) => (
    <button key={m.key} onClick={() => go(m.key)} title={compact ? m.label : undefined}
      className={`group flex w-full items-center gap-3 rounded-xl px-3 py-2 text-left text-[0.92rem] transition
        ${current?.key === m.key ? 'bg-white/15 font-semibold text-white shadow-inner' : 'text-white/70 hover:bg-white/10 hover:text-white'} ${compact ? 'justify-center px-2' : ''}`}>
      <span className="relative shrink-0"><Icon name={m.icon} className={`h-5 w-5 ${current?.key === m.key ? 'text-white' : 'text-white/60 group-hover:text-white'}`} />
        {compact && badge(m.key) > 0 && <span className="absolute -right-1.5 -top-1.5 h-2.5 w-2.5 rounded-full bg-red-500" />}</span>
      {!compact && <span className="flex-1 truncate">{m.label}</span>}
      {!compact && badge(m.key) > 0 && <span className="grid h-5 min-w-5 place-items-center rounded-full bg-red-500 px-1.5 text-[11px] font-semibold text-white">{badge(m.key)}</span>}
    </button>);

  return (
    <div className="flex min-h-screen">
      {person?.kind === 'student' && (auth.can('students') || auth.can('billing') || auth.can('cashbox')
        ? <StudentCardById key={person.id} id={person.id} onClose={() => setPerson(null)} />
        : <NoAccess onClose={() => setPerson(null)} what="la ficha de alumnas" />)}
      {person?.kind === 'employee' && (auth.can('employees') || auth.can('payroll') || auth.can('payroll_hours')
        ? <EmployeeCardById key={person.id} id={person.id} onClose={() => setPerson(null)} />
        : <NoAccess onClose={() => setPerson(null)} what="los expedientes de empleados" />)}
      {open && <div className="fixed inset-0 z-[45] bg-black/40 md:hidden" onClick={() => setOpen(false)} />}
      <aside className={`fixed inset-y-0 left-0 z-50 flex ${compact ? 'w-[4.5rem]' : 'w-64'} transform flex-col bg-gradient-to-b from-[#1e1b2e] via-[#241f3a] to-[#1a1726] transition md:sticky md:top-0 md:h-screen md:shrink-0 md:translate-x-0 ${open ? '' : '-translate-x-full'}`}>
        <div className={`flex items-center gap-2 px-4 pb-3 pt-5 ${compact ? 'justify-center px-2' : ''}`}>
          <div className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-brand text-lg font-bold text-white shadow-lg shadow-brand/30">E</div>
          {!compact && <div className="min-w-0"><div className="font-semibold leading-tight text-white">ESGILA</div><div className="text-[11px] text-white/50">Administración</div></div>}
        </div>
        <MenuSearch entries={entries} compact={compact} />
        <nav className="flex-1 space-y-4 overflow-y-auto px-3 pb-4 pt-2">
          {prefs.menuMode === 'personal'
            ? <div className="space-y-0.5">{ordered.map(item)}</div>
            : GROUPS.map(g => { const ms = nav.filter(m => m.group === g); if (!ms.length) return null; return (
              <div key={g} className="space-y-0.5">
                {!compact && <p className="px-3 pb-1 text-[10px] font-semibold uppercase tracking-wider text-white/35">{g}</p>}
                {ms.map(item)}
              </div>); })}
        </nav>
        <div className={`border-t border-white/10 p-3 text-[10px] text-white/30 ${compact ? 'text-center' : ''}`}>
          <button className="mb-1 flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-xs text-white/50 hover:bg-white/10 hover:text-white" onClick={() => set({ compactMenu: !compact })}>
            <Icon name={compact ? 'expand' : 'collapse'} className="h-4 w-4" />{!compact && 'Hacer menú angosto'}</button>
          {!compact && <>versión {__BUILD__}</>}
        </div>
      </aside>

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-40 flex flex-wrap items-center gap-2 border-b border-black/5 bg-[rgb(var(--bg)/0.85)] px-3 py-2 sm:px-4 sm:py-2.5 backdrop-blur dark:border-white/5 md:px-6">
          <button className="rounded-lg p-2 hover:bg-slate-100 md:hidden" onClick={() => setOpen(!open)} aria-label="Menú"><Icon name="menu" className="h-5 w-5" /></button>
          <div className="flex min-w-0 items-center gap-2 rounded-xl border border-slate-200 bg-white px-2 py-1 shadow-sm">
            <Icon name="building" className="hidden h-4 w-4 text-slate-400 sm:block" />
            <select value={auth.companyId} onChange={e => auth.setCompanyId(e.target.value)} className="max-w-[9.5rem] border-0 bg-transparent py-0.5 pr-6 text-sm font-medium focus:ring-0 sm:max-w-none" aria-label="Sucursal">
              {showAll && <option value="all">Todas las sucursales</option>}
              {auth.companies.filter(c => c.is_active).map(c => <option key={c.id} value={c.id}>{c.trade_name}</option>)}
            </select>
          </div>
          <GlobalSearch entries={entries} />
          <div className="ml-auto flex items-center gap-1">
            {adminMods.length > 0 && <Dropdown open={gear} onClose={() => setGear(false)} button={
              <button onClick={() => setGear(!gear)} className={`grid h-10 w-10 place-items-center rounded-xl transition hover:bg-slate-100 ${adminMods.some(m => m.key === current?.key) ? 'bg-brand/10 text-brand' : 'text-slate-500'}`} title="Configuración">
                <Icon name="gear" className="h-5 w-5" /></button>}>
              <p className="px-3 pb-1 pt-2 text-[11px] font-semibold uppercase tracking-wider text-slate-400">Configuración</p>
              {adminMods.map(m => <button key={m.key} onClick={() => go(m.key)} className={`flex w-full items-center gap-3 rounded-lg px-3 py-2 text-left text-sm hover:bg-slate-100 ${current?.key === m.key ? 'font-semibold text-brand' : ''}`}>
                <Icon name={m.icon} className="h-4 w-4 text-slate-400" />{m.label}</button>)}
            </Dropdown>}
            <button onClick={() => setProfile(true)} className="flex items-center gap-2 rounded-xl px-2 py-1 transition hover:bg-slate-100" title="Mi perfil y apariencia">
              <Avatar path={auth.user?.avatar_path} name={auth.user?.full_name || auth.user?.email || ''} size={34} />
              <span className="hidden text-left text-sm leading-tight sm:block"><span className="block max-w-[11rem] truncate font-medium">{auth.user?.full_name || auth.user?.email}</span>
                <span className="block text-[11px] capitalize text-slate-500">{auth.user?.role}</span></span>
            </button>
          </div>
        </header>
        <main className="mx-auto w-full min-w-0 max-w-[1500px] flex-1 p-3 pb-24 sm:p-4 md:p-6 md:pb-6">
          <div className="mb-5 flex items-center gap-3">
            {current && <span className="grid h-10 w-10 place-items-center rounded-xl bg-brand/10 text-brand"><Icon name={current.icon} className="h-5 w-5" /></span>}
            <h2 className="text-2xl font-semibold tracking-tight">{current?.label}</h2>
          </div>
          {current && current.sections.length > 1 && <div className="mb-4 flex flex-wrap gap-2">
            {current.sections.map(sx => <button key={sx.key} onClick={() => go(`${current.key}:${sx.key}`)}
              className={`flex items-center gap-2 rounded-xl border px-4 py-2 text-sm transition ${curSec?.key === sx.key ? 'border-brand bg-brand text-white shadow-sm' : 'border-slate-200 bg-white text-slate-700 hover:border-brand/40'}`}>
              {sx.label}{secBadge(sx.key) > 0 && <span className="grid h-5 min-w-5 place-items-center rounded-full bg-red-500 px-1.5 text-[11px] font-semibold text-white">{secBadge(sx.key)}</span>}</button>)}
          </div>}
          <div key={`${current?.key}:${curSec?.key}:${nonce}`}>{curSec?.el({ nav })}</div>
        </main>
        {/* Barra inferior en celular: los primeros módulos del menú (en el orden que cada quien eligió) y "Más" */}
        <nav className="fixed inset-x-0 bottom-0 z-40 flex border-t border-black/5 bg-[rgb(var(--surface)/0.96)] pb-[env(safe-area-inset-bottom)] backdrop-blur md:hidden print:hidden">
          {nav.slice(0, 4).map(m => <button key={m.key} onClick={() => go(m.key)}
            className={`flex min-w-0 flex-1 flex-col items-center gap-0.5 px-1 py-2 text-[10.5px] ${current?.key === m.key ? 'font-semibold text-brand' : 'text-slate-500'}`}>
            <span className="relative"><Icon name={m.icon} className="h-5 w-5" />{badge(m.key) > 0 && <span className="absolute -right-2 -top-1.5 grid h-4 min-w-4 place-items-center rounded-full bg-red-500 px-1 text-[9px] font-semibold text-white">{badge(m.key)}</span>}</span>
            <span className="w-full truncate text-center">{m.label}</span></button>)}
          <button onClick={() => setOpen(true)} className="flex min-w-0 flex-1 flex-col items-center gap-0.5 px-1 py-2 text-[10.5px] text-slate-500">
            <Icon name="menu" className="h-5 w-5" /><span>Más</span></button>
        </nav>
      </div>
      {profile && <ProfilePanel modules={all.filter(m => !m.admin).map(m => ({ key: m.key, label: m.label }))} onClose={() => setProfile(false)} />}
    </div>
  );
}


function NoAccess({ what, onClose }: { what: string; onClose: () => void }) {
  return <div className="fixed inset-0 z-[70] flex items-center justify-center bg-black/40 p-4" onClick={onClose}>
    <div className="rounded-2xl bg-white p-5 text-sm shadow-xl">No tienes permiso para ver {what}. <button className="ml-2 text-brand" onClick={onClose}>Cerrar</button></div></div>;
}
