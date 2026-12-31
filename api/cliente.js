// Estudio Bianco · Portal del cliente (Vercel Serverless Function)
//
// GET  /api/cliente?k=<link privado del proyecto>   o   /api/cliente?s=<nombre del link> con la clave en el encabezado x-clave
//   -> { ok, proyecto:{nombre,cliente}, items:[...], respuestas:[...] }
//   Solo los productos de ESE proyecto, sin honorarios, pagos ni notas internas.
//
// POST /api/cliente   { k, itemId, decision, comentario, nombre }
//   decision: 'Aprobado' | 'Cambios solicitados' | 'Rechazado' | '' (solo comentario)
//   -> actualiza "Est. cliente" del producto y deja el registro en la Bitacora del proyecto.
//
// La pagina del cliente nunca recibe llaves de la base de datos: esta funcion usa la llave
// privada SUPABASE_SERVICE_KEY guardada en las variables de entorno de Vercel.

const SB_URL = 'https://iucjhzsnlotojvpyjcfo.supabase.co';
const DECISIONES = ['Aprobado', 'Cambios solicitados', 'Rechazado', 'Por revisar', '']; // 'Por revisar' = deshacer la respuesta
const CAMPOS_ITEM = 'id,cat,item,supplier,qty,unit,space,specs,product_url,image_url,delivery_status,client_status,opt_group,opt_sel,opt_rec,sort_order,client_note,order_date,est_delivery,actual_delivery,order_num,delivery_resp,ship_cost,pay_status,p1amt,p2amt,p3amt,p4amt,p1date,p2date,p3date,p4date,p1method,p2method,p3method,p4method,install_date,vence,paquete,paquete_det,cuando,a_cargo,dentro_de';

// PAQUETES: los productos con el mismo items.paquete se mandan al portal como UNA sola tarjeta con su total.
// El detalle (lista de productos) solo va si el estudio activó paquete_det='1'. La tarjeta usa el id del primer producto
// (asi los comentarios quedan en ese producto); el cliente no aprueba ni descarta un paquete.
const ORD_ENTREGA = ['Por pedir', 'Pedido confirmado', 'En fabricación', 'Por despachar', 'En tránsito', 'Entregado'];
// Obra con productos dentro (24-12-2026): lo que va "dentro de" otro producto no sale suelto; se ve en el detalle del principal.
// Los marcados a cargo de otro ya vienen en el precio del principal (no suman); los adicionales se suman al total de la obra.
function anidarObra(lista) {
  const porId = {}; lista.forEach(x => { porId[x.id] = x; });
  const esHijo = x => x.dentroDe && x.dentroDe !== x.id && porId[x.dentroDe] && !porId[x.dentroDe].dentroDe;
  const hijos = {};
  lista.forEach(x => { if (esHijo(x)) (hijos[x.dentroDe] = hijos[x.dentroDe] || []).push(x); });
  if (!Object.keys(hijos).length) return lista;
  const cuenta = y => !(y.grupo && !y.elegida) && y.estado !== 'Rechazado';
  const tot = y => (+y.cant || 1) * (+y.precio || 0) + (+y.despacho || 0);
  return lista.filter(x => !esHijo(x)).map(x => {
    const h = hijos[x.id]; if (!h) return x;
    const adic = h.filter(y => !y.aCargo && cuenta(y));
    const base = tot(x), extra = adic.reduce((a, y) => a + tot(y), 0);
    return Object.assign({}, x, {
      cant: 1, precio: base + extra, despacho: 0,
      pagado: (+x.pagado || 0) + adic.reduce((a, y) => a + (+y.pagado || 0), 0),
      incluye: { base: base, extra: extra, lista: h.filter(cuenta).map(y => ({ cat: y.cat || '', item: y.item, cant: y.cant, total: tot(y), espacio: y.espacio, imagen: y.imagen, link: y.link, proveedor: y.proveedor, suma: !y.aCargo })) }
    });
  });
}
function agruparPaquetes(lista) {
  const out = [], pos = {};
  lista.forEach(it => {
    if (!it.paquete) { out.push(it); return; }
    if (pos[it.paquete] == null) { pos[it.paquete] = out.length; out.push({ _paq: it.paquete, m: [] }); }
    out[pos[it.paquete]].m.push(it);
  });
  return out.map(o => {
    if (!o._paq) return o;
    const m = o.m, cuentan = m.filter(x => !(x.grupo && !x.elegida) && x.estado !== 'Rechazado' && !x.aCargo);
    const igual = (f) => m.every(x => (x[f] || '') === (m[0][f] || '')) ? (m[0][f] || '') : '';
    const total = cuentan.reduce((a, x) => a + (+x.cant || 1) * (+x.precio || 0) + (+x.despacho || 0), 0);
    const ests = m.map(x => x.estado || '');
    const estado = ests.every(s => s === ests[0]) ? ests[0] : (ests.some(s => !s || s === 'Por revisar') ? '' : 'Aprobado');
    const ent = m.map(x => ORD_ENTREGA.indexOf(x.entrega)).filter(i => i >= 0);
    const fechas = (f) => m.map(x => x[f] || '').filter(Boolean).sort();
    const llegaTodo = m.every(x => x.llego);
    const conImg = m.find(x => x.imagen);
    return {
      id: m[0].id, cat: igual('cat') || m[0].cat, item: o._paq, proveedor: igual('proveedor') || 'Varios', cant: 1, precio: total, despacho: 0,
      espacio: igual('espacio'), specs: '', link: '', imagen: conImg ? conImg.imagen : '',
      entrega: ent.length ? ORD_ENTREGA[Math.min.apply(null, ent)] : 'Por pedir', estado: estado,
      compra: null, grupo: '', elegida: false, recomendada: false, nota: m.map(x => x.nota).filter(Boolean)[0] || '',
      pagado: cuentan.reduce((a, x) => a + (+x.pagado || 0), 0), llega: fechas('llega').pop() || '', llego: llegaTodo ? (fechas('llego').pop() || '') : '',
      pedido: fechas('pedido')[0] || '', instala: fechas('instala').pop() || '', vence: '',
      pagos: [].concat.apply([], m.map(x => x.pagos || [])), cuando: igual('cuando'), aCargo: igual('aCargo'),
      paquete: { n: m.length, ids: m.map(x => x.id), detalle: m.some(x => x.paqueteDet) ? cuentan.map(x => ({ item: x.item, cant: x.cant, total: (+x.cant || 1) * (+x.precio || 0) + (+x.despacho || 0), espacio: x.espacio, imagen: x.imagen, link: x.link })) : null }
    };
  });
}
const CAMPOS_PROY = 'id,name,client,status,stage,stage_dates,addr,start_date,facturacion,requisitos,color,portada';
// A quién puede escribir el cliente (sección "Datos del proyecto y contactos" del portal)
const DCTO_TRANSF = 0.05; // descuento por pago con transferencia en los honorarios del estudio
const CONTACTOS = [
  { area: 'Dirección de diseño', nombre: 'Ankel Rocha', correo: 'hola@estudiobianco.cl', telefono: '', para: 'Supervisión de propuestas de diseño, decisiones y aprobaciones de clientes.' },
  { area: 'Coordinación técnica', nombre: 'Javiera Farías', correo: 'oficina@estudiobianco.cl', telefono: '', para: 'Levantamiento, desarrollo técnico de propuestas y coordinación con proveedores.' },
  { area: 'Administración y pagos', nombre: 'Felipe Romo', correo: 'administracion@estudiobianco.cl', telefono: '', para: 'Cotizaciones, información de pagos, cobros y solicitudes financieras.' }
];

function llave() { return process.env.SUPABASE_SERVICE_KEY || ''; }
function H(extra) { const k = llave(); return Object.assign({ apikey: k, Authorization: 'Bearer ' + k, 'Content-Type': 'application/json' }, extra || {}); }

async function sb(path, opt) {
  const r = await fetch(SB_URL + '/rest/v1/' + path, Object.assign({ headers: H() }, opt || {}));
  const t = await r.text();
  if (!r.ok) throw new Error('Supabase ' + r.status + ': ' + t.slice(0, 200));
  return t ? JSON.parse(t) : null;
}

function tokenValido(k) { return typeof k === 'string' && /^[A-Za-z0-9_-]{20,64}$/.test(k); }

async function proyectoDe(k) {
  if (!tokenValido(k)) return null;
  // Los links viven en la tabla portal_links (solo la administradora y este servidor la leen)
  const l = await sb('portal_links?select=project_id&token=eq.' + encodeURIComponent(k) + '&limit=1');
  if (!l || !l[0]) return null;
  const p = await sb('projects?select=' + CAMPOS_PROY + '&id=eq.' + encodeURIComponent(l[0].project_id) + '&limit=1');
  return p && p[0] ? p[0] : null;
}

// Link con nombre (clientes.../tulio-pulgar) + clave de 4 numeros.
// La clave esta cifrada en la base (bcrypt): este servidor solo pregunta "¿es correcta?" con portal_verificar().
// Bloqueo escalonado por link (5 fallos: 15 min, 10: 1 hora, 20: 24 horas) y por direccion IP (30 fallos: 1 hora).
// A los 20 fallos seguidos se avisa a la administradora en sus pendientes.
function slugValido(s) { return typeof s === 'string' && /^[a-z0-9][a-z0-9-]{2,60}$/.test(s); }
function minutosBloqueo(f) { return f >= 20 ? 24 * 60 : f >= 10 ? 60 : f >= 5 ? 15 : 0; }
async function intentos(clave) {
  const e = ((await sb('portal_intentos?select=fallos,bloqueado_hasta,updated_at&slug=eq.' + encodeURIComponent(clave))) || [])[0];
  if (!e) return { fallos: 0 };
  // Si el ultimo fallo fue hace mas de un dia, el contador parte de nuevo
  if (e.updated_at && Date.now() - new Date(e.updated_at).getTime() > 24 * 3600000 && !(e.bloqueado_hasta && new Date(e.bloqueado_hasta) > new Date())) return { fallos: 0 };
  return e;
}
async function anotarFallo(clave, f, min) {
  await sb('portal_intentos?on_conflict=slug', { method: 'POST', headers: H({ Prefer: 'resolution=merge-duplicates,return=minimal' }), body: JSON.stringify({ slug: clave, fallos: f, bloqueado_hasta: min ? new Date(Date.now() + min * 60000).toISOString() : null, updated_at: new Date().toISOString() }) });
}
async function avisarAdmin(slug, pid) {
  try {
    await sb('pendientes', { method: 'POST', headers: H({ Prefer: 'return=minimal' }), body: JSON.stringify({ texto: '⚠ Seguridad: el portal "' + slug + '" recibió 20 claves incorrectas seguidas y quedó bloqueado 24 horas. Si no fue tu cliente, cámbiale la clave.', project_id: pid, prioridad: 'Alta', responsable: 'Ankel', hecho: false }) });
  } catch (e) {}
}
async function acceso(q) {
  if (q.k) { const p = await proyectoDe(q.k); return p ? { p: p } : { cod: 404 }; }
  if (!slugValido(q.s)) return { cod: 404 };
  // Links "obra-..." = portal de obra (contratistas y mueblistas): tabla portal_obra, solo planos, renders y recorrido 3D
  const esObra = /^obra-/.test(q.s);
  const lk = esObra
    ? await sb('portal_obra?select=project_id,nombre,sin_clave&slug=eq.' + encodeURIComponent(q.s) + '&activo=eq.true&or=(pin.not.is.null,sin_clave.eq.true)&limit=1')
    : await sb('portal_links?select=project_id&slug=eq.' + encodeURIComponent(q.s) + '&pin=not.is.null&limit=1');
  if (!lk || !lk[0]) return { cod: 404 };
  const r = await sb('projects?select=' + CAMPOS_PROY + '&id=eq.' + encodeURIComponent(lk[0].project_id) + '&limit=1');
  if (!r || !r[0]) return { cod: 404 };
  // Link de obra "sin clave" (lo eligió Ankel, 02-12-2026): abre directo; el slug lleva un código al azar
  if (esObra && lk[0].sin_clave) return { p: r[0], obra: { nombre: lk[0].nombre || '' } };
  const ipClave = 'ip:' + String(q.ip || '').slice(0, 60);
  const est = await intentos(q.s), estIp = q.ip ? await intentos(ipClave) : { fallos: 0 };
  const bloq = [est, estIp].map(e => e.bloqueado_hasta ? new Date(e.bloqueado_hasta) : null).filter(d => d && d > new Date()).sort((a, b) => b - a)[0];
  if (bloq) return { cod: 429, min: Math.max(1, Math.ceil((bloq - Date.now()) / 60000)) };
  const pin = String(q.pin || '').replace(/\D/g, '');
  if (!pin) return { cod: 401 };
  const ok = await sb(esObra ? 'rpc/portal_obra_verificar' : 'rpc/portal_verificar', { method: 'POST', body: JSON.stringify({ p_slug: q.s, p_pin: pin }) });
  if (ok !== true) {
    const f = (est.fallos || 0) + 1, min = minutosBloqueo(f);
    await anotarFallo(q.s, f, min);
    if (q.ip) { const fi = (estIp.fallos || 0) + 1; await anotarFallo(ipClave, fi, fi >= 30 ? 60 : 0); }
    if (f === 20) await avisarAdmin(q.s, lk[0].project_id);
    return { cod: min ? 429 : 401, mala: true, quedan: min ? 0 : Math.max(0, (f >= 10 ? 20 : f >= 5 ? 10 : 5) - f), min: min };
  }
  if (est.fallos || est.bloqueado_hasta) await sb('portal_intentos?slug=eq.' + encodeURIComponent(q.s), { method: 'PATCH', headers: H({ Prefer: 'return=minimal' }), body: JSON.stringify({ fallos: 0, bloqueado_hasta: null, updated_at: new Date().toISOString() }) });
  return { p: r[0], obra: esObra ? { nombre: lk[0].nombre || '' } : null };
}
// VISTA EQUIPO (16-11-2026): Javiera (o Ankel) ve el portal de un cliente desde la app, con SU sesión de la app.
// Sin clave del cliente. El link solo no sirve: hace falta el token de la sesión de la app (encabezado x-equipo),
// el perfil activo y, para el equipo, haber escrito la clave hace menos de 24 horas.
// A esta vista nunca se le mandan honorarios, pagos, plan de pagos, abonos, facturación ni "Cómo va tu proyecto".
async function accesoEquipo(tok, pid) {
  tok = String(tok || ''); pid = String(pid || '');
  if (!/^[A-Za-z0-9._-]{20,4000}$/.test(tok) || !/^[A-Za-z0-9_-]{1,80}$/.test(pid)) return { cod: 401, error: 'Entra a la app con tu clave y abre el portal desde el proyecto.' };
  const r = await fetch(SB_URL + '/auth/v1/user', { headers: { apikey: llave(), Authorization: 'Bearer ' + tok } });
  if (!r.ok) return { cod: 401, error: 'Tu sesión de la app expiró. Vuelve a la app, entra con tu clave y abre de nuevo el portal.' };
  const u = await r.json();
  const pf = ((await sb('perfiles?select=rol,activo,nombre&user_id=eq.' + encodeURIComponent(u.id))) || [])[0];
  if (!pf || ['admin', 'trabajador'].indexOf(pf.rol) < 0 || (pf.rol !== 'admin' && pf.activo === false)) return { cod: 403, error: 'Tu usuario no tiene acceso a esta vista.' };
  if (pf.rol !== 'admin') {
    // 24 horas desde que escribió su clave (el token de Supabase guarda cuándo se entró con contraseña)
    let pay = {}; try { pay = JSON.parse(Buffer.from(tok.split('.')[1].replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8')); } catch (e) {}
    const pw = (pay.amr || []).filter(a => a && a.method === 'password').map(a => +a.timestamp || 0).sort((a, b) => b - a)[0] || 0;
    if (!pw || Date.now() / 1000 - pw > 24 * 3600) return { cod: 401, error: 'Por seguridad, cada 24 horas debes volver a entrar a la app con tu clave.' };
  }
  const pr = await sb('projects?select=' + CAMPOS_PROY + '&id=eq.' + encodeURIComponent(pid) + '&limit=1');
  if (!pr || !pr[0]) return { cod: 404, error: 'No se encontró el proyecto.' };
  return { p: pr[0], nombre: pf.nombre || '' };
}

function negar(res, a) {
  if (a.cod === 429) return res.status(429).json({ ok: false, bloqueado: true, error: 'Hubo demasiados intentos con una clave incorrecta. Intenta de nuevo en ' + (a.min >= 90 ? Math.round(a.min / 60) + ' horas' : (a.min || 15) + ' minutos') + '.' });
  if (a.cod === 401) return res.status(401).json({ ok: false, pin: true, error: a.mala ? 'La clave no es correcta.' + (a.quedan ? ' Te quedan ' + a.quedan + ' intento' + (a.quedan === 1 ? '' : 's') + '.' : '') : '' });
  return res.status(404).json({ ok: false, error: 'Este link no es válido o fue desactivado.' });
}

// "Detalles de tu servicio": qué incluye, la cotización (link temporal de 1 hora) y las cuotas de honorarios
async function servicioDe(p) {
  const id = encodeURIComponent(p.id);
  const sv = ((await sb('servicio?select=*&project_id=eq.' + id)) || [])[0];
  if (sv && sv.mostrar === false) return null;
  const hon = (await sb('items?select=id,item,qty,unit,pay_status,p1amt,p2amt,p3amt,p4amt,p1date,p2date,p3date,p4date,vence,sort_order&project_id=eq.' + id + '&cat=eq.Honorarios')) || [];
  if (!sv && !hon.length) return null;
  hon.sort((a, b) => (a.sort_order == null ? a.id : a.sort_order) - (b.sort_order == null ? b.id : b.sort_order));
  const cuotas = hon.map(x => {
    const tot = (+x.qty || 1) * (+x.unit || 0);
    const pp = ['p1amt', 'p2amt', 'p3amt', 'p4amt'].reduce((a, k) => a + (+x[k] || 0), 0);
    // Pagar por transferencia tiene 5% de descuento: pagar desde el 94% del valor cuenta como pagada (redondeos)
    const montoDcto = Math.round(tot * (1 - DCTO_TRANSF));
    const pagada = x.pay_status === 'Pagado' || (pp > 0 && pp >= tot * 0.94);
    const fechas = [x.p1date, x.p2date, x.p3date, x.p4date].filter(f => /^\d{4}-\d{2}-\d{2}$/.test(f || '') && f > '2000').sort();
    return { concepto: x.item || 'Etapa', monto: tot, montoDcto: montoDcto, vence: x.vence || '', pagada: pagada, pagado: pagada ? (pp > 0 ? pp : tot) : Math.min(pp, tot), fechaPago: fechas.length ? fechas[fechas.length - 1] : '' };
  });
  let cotizacion = '';
  if (sv && sv.cotizacion_path) {
    const r = await fetch(SB_URL + '/storage/v1/object/sign/servicio/' + sv.cotizacion_path.split('/').map(encodeURIComponent).join('/'), { method: 'POST', headers: H(), body: JSON.stringify({ expiresIn: 3600 }) });
    if (r.ok) { const j = await r.json(); if (j.signedURL) cotizacion = SB_URL + '/storage/v1' + j.signedURL; }
  }
  const total = cuotas.reduce((a, c) => a + c.monto, 0), pagado = cuotas.reduce((a, c) => a + c.pagado, 0);
  // Lo que falta: etapas no pagadas, a precio normal y con el descuento por transferencia
  const pend = cuotas.filter(c => !c.pagada);
  const saldo = pend.reduce((a, c) => a + c.monto - c.pagado, 0), saldoDcto = pend.reduce((a, c) => a + Math.max(0, c.montoDcto - c.pagado), 0);
  return { incluye: sv ? sv.incluye || '' : '', cotizacion: cotizacion, cotizacionNombre: sv ? sv.cotizacion_nombre || '' : '', cuotas: cuotas, total: total, pagado: pagado, saldo: saldo, saldoDcto: saldoDcto, dcto: DCTO_TRANSF };
}

// Cuánto está pagado de cada producto: las cuotas con fecha o medio de pago (una cuota sin fecha ni medio
// es un pago planificado, no hecho) o, si el producto está marcado "Pagado", el total (error 11-11-2026)
// MISMA REGLA QUE LA APP (index.html, rCKPI y Plan de pagos). Si cambias una, cambia la otra.
// Pagado de un producto = cuotas con fecha o medio + transferencias a proveedores marcadas [it:ID];
// si está marcado "Pagado", el total. Pagado del proyecto = suma de productos + transferencias sin producto (abonos).
function pagadoDe(x, mov) {
  const tot = (+x.qty || 1) * (+x.unit || 0) + (+x.ship_cost || 0);
  const pp = [1, 2, 3, 4].reduce((a, n) => a + ((+x['p' + n + 'amt'] > 0 && (String(x['p' + n + 'date'] || '').trim() || String(x['p' + n + 'method'] || '').trim())) ? +x['p' + n + 'amt'] : 0), 0);
  if (x.pay_status === 'Pagado') return tot;
  return Math.min(pp + (+mov || 0), tot);
}

// Transferencias a proveedores (pestaña Pagos de la app): las marcadas [it:ID] son de un producto;
// las demás son abonos del proyecto (ej. "Abono muebles a medida 03").
async function movimientosDe(p) {
  const rows = (await sb('supplier_payments?select=id,supplier,amount,pdate,nota&project_id=eq.' + encodeURIComponent(p.id) + '&order=pdate,id')) || [];
  const porItem = {}, abonos = [];
  rows.forEach(r => {
    const m = /^\[it:(\d+)\]/.exec(String(r.nota || ''));
    if (m) porItem[m[1]] = (porItem[m[1]] || 0) + (+r.amount || 0);
    else if (+r.amount > 0) abonos.push({ fecha: r.pdate || '', proveedor: (r.supplier || '').trim(), monto: +r.amount });
  });
  return { porItem, abonos };
}

// Plan de pagos: bloques que arma el estudio (fecha + productos del listado). El monto se suma solo
// con los productos del bloque (por el porcentaje si es un adelanto), salvo que el estudio fije un monto.
// Los abonos del proyecto se descuentan de los bloques del mismo proveedor, en orden de fecha.
async function planDe(p, items, abonos) {
  const bl = (await sb('plan_pagos?select=id,titulo,fecha,fecha_txt,item_ids,porcentaje,monto,estado,nota,color,orden&project_id=eq.' + encodeURIComponent(p.id) + '&order=orden,fecha,id')) || [];
  const porId = {}; items.forEach(x => { porId[x.id] = x; });
  const out = bl.map(b => {
    const its = (b.item_ids || []).map(i => porId[i]).filter(Boolean);
    const base = its.filter(x => !x.a_cargo).reduce((a, x) => a + (+x.qty || 1) * (+x.unit || 0) + (+x.ship_cost || 0), 0);
    const pct = b.porcentaje == null || b.porcentaje === '' ? 100 : +b.porcentaje;
    const monto = b.monto != null && b.monto !== '' ? +b.monto : Math.round(base * pct / 100);
    const provs = []; its.forEach(x => { if (x.supplier && provs.indexOf(x.supplier) < 0) provs.push(x.supplier); });
    return { id: b.id, titulo: b.titulo || '', fecha: b.fecha || '', fechaTxt: b.fecha_txt || '', monto: monto, porcentaje: pct, estado: b.estado || 'Pendiente', nota: b.nota || '', color: b.color || '', items: its.map(x => x.id), proveedores: provs, abonado: 0 };
  });
  repartirAbonos(out, abonos || []);
  return out;
}
function repartirAbonos(bloques, abonos) {
  const norm = s => String(s || '').trim().toLowerCase();
  const orden = bloques.slice().sort((a, b) => ((a.fecha || '9999') < (b.fecha || '9999') ? -1 : (a.fecha || '9999') > (b.fecha || '9999') ? 1 : a.id - b.id));
  abonos.forEach(ab => {
    let resto = +ab.monto || 0;
    orden.forEach(b => {
      if (resto <= 0 || b.proveedores.map(norm).indexOf(norm(ab.proveedor)) < 0) return;
      const cabe = Math.max(0, b.monto - b.abonado); const pone = Math.min(cabe, resto);
      b.abonado += pone; resto -= pone;
    });
  });
  bloques.forEach(b => { if (b.estado !== 'Pagado' && b.monto > 0 && b.abonado >= b.monto) b.estado = 'Pagado'; });
}

// "Cómo va tu proyecto": etapa, próximas reuniones marcadas para el cliente y avances de obra.
// Solo sale lo que el estudio marcó "Mostrar al cliente"; las partidas de obra y los hitos salen salvo que se desmarquen.
async function seguimientoDe(p) {
  const ls = (await sb('logs?select=id,date,due_date,type,title,status,category,extra,description,commits&project_id=eq.' + encodeURIComponent(p.id) + '&or=(category.is.null,category.not.in.(cliente,visita,actividad,lamina,render,cotizacion,vistadoc,recorrido))&order=date')) || [];
  const hoy = hoySantiago(), proximas = [], avances = [], reuniones = [];
  ls.forEach(l => {
    let x = {}; try { x = l.extra ? JSON.parse(l.extra) : {}; } catch (e) {}
    const obra = l.type === '🏗 Partida de obra' || l.type === 'Hito';
    const reunionCliente = l.type === 'Reunión con cliente';
    const visible = x.cliente_visible === true || ((obra || reunionCliente) && x.cliente_visible !== false);
    if (!visible) return;
    const adicional = /adicional/i.test(l.title || '');
    if (l.type !== 'Evento' && /reuni/i.test(l.type || '')) { reuniones.push({ fecha: l.date || '', titulo: l.title || 'Reunión', resumen: String(l.description || '').slice(0, 4000), acuerdos: String(l.commits || '').slice(0, 2000), adicional: adicional }); return; }
    if (l.type === 'Evento') {
      // Futura y sin realizar: "Lo que viene". Ya realizada: queda en la bitácora (sin la descripción del calendario, que es interna)
      if ((l.date || '') >= hoy && !/Completad/i.test(l.status || '')) proximas.push({ fecha: l.date, hora: x.start || '', titulo: l.title || 'Reunión', lugar: x.loc || '' });
      else reuniones.push({ fecha: l.date || '', titulo: l.title || 'Reunión', resumen: '', acuerdos: '', adicional: adicional });
      return;
    }
    if (l.type === 'Tarea' || l.type === 'Compromiso') return;
    avances.push({ fecha: l.date || '', hasta: obra && l.due_date && l.due_date !== l.date ? l.due_date : '', tipo: l.type === '🏗 Partida de obra' ? 'Partida de obra' : (l.type || ''), titulo: l.title || '', estado: /Completad|Hecho|Terminad/i.test(l.status || '') ? 'Terminado' : (obra ? 'En curso o programado' : '') });
  });
  return { etapa: p.stage || '', fechas: p.stage_dates || {}, proximas: proximas.slice(0, 8), avances: avances.reverse().slice(0, 40), reuniones: reuniones.reverse().slice(0, 20) };
}

function hoySantiago() {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Santiago', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
}
function limpio(s, max) { return String(s == null ? '' : s).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '').trim().slice(0, max); }

// Proveedores de los productos del proyecto, con sus datos publicos de contacto (tabla suppliers).
// Calza por nombre sin tildes ni espacios, o por los nombres antiguos de proveedores unidos ("También escrito: X").
function normN(s) { return String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]/g, ''); }
async function proveedoresDe(items) {
  const nombres = {}; items.forEach(x => { const n = (x.supplier || '').trim(); if (n) nombres[normN(n)] = n; });
  if (!Object.keys(nombres).length) return [];
  const sups = (await sb('suppliers?select=name,phone,email,web,addr,contact,city,category,specialty,notes')) || [];
  const out = [], vistos = {};
  Object.keys(nombres).forEach(k => {
    const s = sups.find(x => normN(x.name) === k) || sups.find(x => (String(x.notes || '').match(/También escrito: [^·]+/g) || []).some(a => normN(a.replace('También escrito: ', '')) === k));
    const nombre = s ? s.name : nombres[k], clave = normN(nombre);
    if (vistos[clave]) return; vistos[clave] = 1;
    const n = items.filter(x => { const kk = normN(x.supplier); return kk === k || (s && kk === normN(s.name)); }).length;
    out.push({ nombre: nombre, rubro: s ? s.category || '' : '', especialidad: s ? s.specialty || '' : '', telefono: s ? s.phone || '' : '', correo: s ? s.email || '' : '', web: s ? s.web || '' : '', direccion: s ? s.addr || '' : '', ciudad: s ? s.city || '' : '', productos: n });
  });
  return out.sort((a, b) => a.nombre.localeCompare(b.nombre, 'es'));
}

// "Lo compré yo": el cliente registra su compra; queda en los datos de seguimiento del producto
async function compra(p, b, res) {
  const itemId = +b.itemId, fecha = limpio(b.fecha, 10), entrega = limpio(b.entrega, 10), orden = limpio(b.orden, 60), com = limpio(b.comentario, 1000), nombre = limpio(b.nombre, 80) || 'Cliente';
  const esFecha = d => /^\d{4}-\d{2}-\d{2}$/.test(d);
  if (!(itemId > 0) || !esFecha(fecha) || (entrega && !esFecha(entrega))) return res.status(400).json({ ok: false, error: 'Revisa las fechas.' });
  const campos = 'items?select=id,item,cat,delivery_status,track_note,unit,p1amt,p2amt,p3amt,p4amt,paquete,order_date,client_status,opt_group,opt_sel,pay_status&project_id=eq.' + encodeURIComponent(p.id);
  const it = await sb(campos + '&id=eq.' + itemId + '&limit=1');
  if (!it || !it[0] || it[0].cat === 'Honorarios') return res.status(404).json({ ok: false, error: 'Producto no encontrado.' });
  // Paquete (16-12-2026): la compra vale para todos sus productos que falten por comprar; sin precio ni despacho, que son por producto
  const paq = it[0].paquete || '';
  let lista = [it[0]];
  if (paq) {
    lista = ((await sb(campos + '&paquete=eq.' + encodeURIComponent(paq) + '&cat=neq.Honorarios')) || []).filter(x => !x.order_date && x.client_status !== 'Rechazado' && x.pay_status !== 'Devuelto' && !(x.opt_group && x.opt_sel !== '1'));
    if (!lista.length) return res.status(400).json({ ok: false, error: 'Esta compra ya estaba registrada.' });
    b.precio = ''; b.despacho = '';
  }
  // Precio que pagó el cliente (por unidad, opcional): reemplaza el precio del listado
  const precio = Math.round(+String(b.precio || '').replace(/[^0-9]/g, '') || 0);
  const conPrecio = precio > 0 && precio < 1e10 && precio !== +it[0].unit;
  // Costo de despacho que pagó el cliente (opcional): se guarda en items.ship_cost
  const despacho = Math.round(+String(b.despacho || '').replace(/[^0-9]/g, '') || 0);
  const conDespacho = despacho > 0 && despacho < 1e9;
  const nota = 'Comprado por el cliente (' + nombre + ') el ' + fecha + (orden ? ' · orden ' + orden : '') + (conPrecio ? ' · pagó $' + precio.toLocaleString('es-CL') + ' (antes $' + (+it[0].unit || 0).toLocaleString('es-CL') + ')' : '') + (conDespacho ? ' · despacho $' + despacho.toLocaleString('es-CL') : '') + (com ? ' · ' + com : '');
  await Promise.all(lista.map(x => {
    const cambio = { order_date: fecha, delivery_resp: 'Cliente', order_num: orden, track_note: ((x.track_note || '') + (x.track_note ? '\n' : '') + nota).slice(0, 4000) };
    if (conPrecio) cambio.unit = precio;
    if (conDespacho) cambio.ship_cost = despacho;
    // Lo pagó el cliente directo a la tienda: queda pagado (si el estudio no registró pagos propios)
    const pagosEstudio = ['p1amt', 'p2amt', 'p3amt', 'p4amt'].reduce((a, k) => a + (+x[k] || 0), 0);
    if (!pagosEstudio) cambio.pay_status = 'Pagado';
    if (entrega) cambio.est_delivery = entrega;
    if (!x.delivery_status || x.delivery_status === 'Por pedir') cambio.delivery_status = 'Pedido confirmado';
    return sb('items?project_id=eq.' + encodeURIComponent(p.id) + '&id=eq.' + x.id, { method: 'PATCH', headers: H({ Prefer: 'return=minimal' }), body: JSON.stringify(cambio) });
  }));
  await sb('logs', { method: 'POST', headers: H({ Prefer: 'return=minimal' }), body: JSON.stringify({
    id: Date.now() * 10 + Math.floor(Math.random() * 10), project_id: p.id, date: hoySantiago(), type: 'Nota general',
    title: ('Cliente compró: ' + (paq ? paq + ' (' + lista.length + ' productos)' : it[0].item || 'producto')).slice(0, 200), description: nota + (entrega ? ' · entrega aprox. ' + entrega : ''),
    commits: '', responsible: nombre, due_date: '', status: 'Completada', amount: 0, category: 'cliente', item_id: itemId,
    extra: JSON.stringify({ cliente: true, compra: { fecha: fecha, entrega: entrega, orden: orden, precio: conPrecio ? precio : 0, despacho: conDespacho ? despacho : 0 }, autor: 'cliente', at: new Date().toISOString() })
  }) });
  return res.status(200).json({ ok: true });
}

// Respuesta del cliente a una lámina o render: queda en su status y en un registro de la bitácora
async function respuestaDoc(p, b, res) {
  const docId = +b.docId, decision = DECISIONES.indexOf(b.decision) >= 0 ? b.decision : null;
  const comentario = limpio(b.comentario, 2000), nombre = limpio(b.nombre, 80) || 'Cliente';
  if (!(docId > 0) || decision === null) return res.status(400).json({ ok: false, error: 'Respuesta no válida.' });
  if (!decision && !comentario) return res.status(400).json({ ok: false, error: 'Escribe un comentario.' });
  if (decision === 'Cambios solicitados' && !comentario) return res.status(400).json({ ok: false, error: 'Cuéntanos qué cambio quieres.' });
  const d = await sb('logs?select=id,title,category,extra&project_id=eq.' + encodeURIComponent(p.id) + '&id=eq.' + docId + '&category=in.(lamina,render,cotizacion,recorrido)&limit=1');
  if (!d || !d[0]) return res.status(404).json({ ok: false, error: 'Documento no encontrado.' });
  let x = {}; try { x = d[0].extra ? JSON.parse(d[0].extra) : {}; } catch (e) {}
  if (x.oculto) return res.status(404).json({ ok: false, error: 'Documento no encontrado.' });
  if (decision) await sb('logs?project_id=eq.' + encodeURIComponent(p.id) + '&id=eq.' + docId, { method: 'PATCH', headers: H({ Prefer: 'return=minimal' }), body: JSON.stringify({ status: decision === 'Por revisar' ? '' : decision }) });
  const titulo = (decision === 'Por revisar' ? 'Cliente deshizo su respuesta' : decision ? 'Cliente: ' + decision : 'Comentario del cliente') + ' · ' + (d[0].title || (d[0].category === 'render' ? 'render' : d[0].category === 'cotizacion' ? 'cotización' : 'lámina'));
  await sb('logs', { method: 'POST', headers: H({ Prefer: 'return=minimal' }), body: JSON.stringify({
    id: Date.now() * 10 + Math.floor(Math.random() * 10), project_id: p.id, date: hoySantiago(), type: 'Nota general', title: titulo.slice(0, 200),
    description: comentario, commits: '', responsible: nombre, due_date: '', status: 'Completada', amount: 0, category: 'cliente', item_id: null,
    extra: JSON.stringify({ cliente: true, decision: decision, docId: docId, version: (x.versiones || []).length + 1, autor: 'cliente', at: new Date().toISOString() })
  }) });
  return res.status(200).json({ ok: true });
}

// Ingreso al portal: queda constancia (nombre, fecha y hora). Si la misma persona vuelve antes de 30 minutos, no se repite.
async function visita(p, nombre, req, res, esObra) {
  if (!nombre) return res.status(400).json({ ok: false, error: 'Escribe tu nombre.' });
  const ult = await sb('logs?select=extra&project_id=eq.' + encodeURIComponent(p.id) + '&category=eq.visita&responsible=eq.' + encodeURIComponent(nombre) + '&order=id.desc&limit=1');
  if (ult && ult[0]) { let x = {}; try { x = JSON.parse(ult[0].extra || '{}'); } catch (e) {} if (x.at && Date.now() - Date.parse(x.at) < 30 * 60 * 1000) return res.status(200).json({ ok: true, repetida: true }); }
  const ua = String((req.headers || {})['user-agent'] || ''), equipo = /iphone|android|mobile/i.test(ua) ? 'celular' : /ipad|tablet/i.test(ua) ? 'tablet' : 'computador';
  await sb('logs', { method: 'POST', headers: H({ Prefer: 'return=minimal' }), body: JSON.stringify({
    id: Date.now() * 10 + Math.floor(Math.random() * 10), project_id: p.id, date: hoySantiago(), type: 'Nota general', title: 'Ingresó al portal', description: '',
    commits: '', responsible: nombre, due_date: '', status: 'Completada', amount: 0, category: 'visita', item_id: null,
    extra: JSON.stringify(Object.assign({ visita: true, equipo: equipo, at: new Date().toISOString() }, esObra ? { obra: true } : {}))
  }) });
  return res.status(200).json({ ok: true });
}

// El cliente abrió una lámina, render o cotización: queda un registro (category 'vistadoc', solo lo ve la
// administradora). Si la misma persona abre el mismo documento antes de 10 minutos, no se cuenta de nuevo. (02-12-2026)
async function vistaDoc(p, b, res, obra) {
  // Con link de proveedor (portal de obra) el nombre sale del link, no de lo que mande el navegador
  const docId = +b.docId, nombre = obra ? (obra.nombre || 'Contratista') : (limpio(b.nombre, 80) || 'Cliente'), quien = obra ? 'obra' : 'cliente';
  if (!(docId > 0)) return res.status(400).json({ ok: false });
  const d = await sb('logs?select=id&project_id=eq.' + encodeURIComponent(p.id) + '&id=eq.' + docId + '&category=in.(' + (obra ? 'lamina,render,recorrido' : 'lamina,render,cotizacion,recorrido') + ')&limit=1');
  if (!d || !d[0]) return res.status(404).json({ ok: false });
  const ult = await sb('logs?select=extra&project_id=eq.' + encodeURIComponent(p.id) + '&category=eq.vistadoc&responsible=eq.' + encodeURIComponent(nombre) + '&order=id.desc&limit=5');
  const reciente = (ult || []).some(l => { let x = {}; try { x = JSON.parse(l.extra || '{}'); } catch (e) {} return +x.docId === docId && (x.quien || 'cliente') === quien && x.at && Date.now() - Date.parse(x.at) < 10 * 60 * 1000; });
  if (reciente) return res.status(200).json({ ok: true, repetida: true });
  await sb('logs', { method: 'POST', headers: H({ Prefer: 'return=minimal' }), body: JSON.stringify({
    id: Date.now() * 10 + Math.floor(Math.random() * 10), project_id: p.id, date: hoySantiago(), type: 'Nota general', title: 'Vio un documento', description: '',
    commits: '', responsible: nombre, due_date: '', status: 'Completada', amount: 0, category: 'vistadoc', item_id: null,
    extra: JSON.stringify({ docId: docId, quien: quien, at: new Date().toISOString() })
  }) });
  return res.status(200).json({ ok: true });
}

// "Terminé de revisar": cuenta las respuestas actuales y deja un registro con el resumen
async function terminar(p, nombre, res) {
  const its = (await sb('items?select=item,client_status,opt_group,opt_sel&project_id=eq.' + encodeURIComponent(p.id) + '&cat=neq.Honorarios')) || [];
  const c = { Aprobado: [], 'Cambios solicitados': [], Rechazado: [], 'Por revisar': [] };
  its.forEach(x => { const s = x.client_status || 'Por revisar'; (c[s] || c['Por revisar']).push(x.item || 'producto'); });
  const resumen = { aprobados: c.Aprobado.length, cambios: c['Cambios solicitados'].length, descartados: c.Rechazado.length, pendientes: c['Por revisar'].length, total: its.length };
  const lista = (t, a) => a.length ? t + ' (' + a.length + '): ' + a.join(', ') : '';
  const desc = [lista('Aprobados', c.Aprobado), lista('Cambios pedidos', c['Cambios solicitados']), lista('Descartados', c.Rechazado), lista('Sin responder', c['Por revisar'])].filter(Boolean).join('\n');
  const fecha = hoySantiago();
  await sb('logs', { method: 'POST', headers: H({ Prefer: 'return=minimal' }), body: JSON.stringify({
    id: Date.now() * 10 + Math.floor(Math.random() * 10), project_id: p.id, date: fecha, type: 'Nota general',
    title: 'Cliente terminó su revisión: ' + resumen.aprobados + ' aprobados, ' + resumen.cambios + ' con cambios, ' + resumen.descartados + ' descartados',
    description: desc.slice(0, 8000), commits: '', responsible: nombre, due_date: '', status: 'Completada', amount: 0, category: 'cliente', item_id: null,
    extra: JSON.stringify({ cliente: true, fin: true, resumen: resumen, autor: 'cliente', at: new Date().toISOString() })
  }) });
  return res.status(200).json({ ok: true, resumen: resumen, fecha: fecha });
}

module.exports = async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Robots-Tag', 'noindex');
  if (!llave()) return res.status(503).json({ ok: false, error: 'El portal aún no está configurado (falta la llave privada en Vercel).' });

  try {
    if (req.method === 'GET') {
      const q = req.query || {};
      let p, eq = null, obra = null;
      if (q.equipo) {
        eq = await accesoEquipo(req.headers['x-equipo'], q.equipo);
        if (!eq.p) return res.status(eq.cod || 401).json({ ok: false, equipo: true, error: eq.error });
        p = eq.p;
      } else {
        const a = await acceso({ k: q.k, s: q.s, pin: req.headers['x-clave'], ip: String(req.headers['x-forwarded-for'] || '').split(',')[0].trim() });
        if (!a.p) return negar(res, a);
        p = a.p; obra = a.obra || null;
      }
      // Devueltos (23-12-2026): no se muestran; en un cambio el cliente ve el producto nuevo con lo ya pagado
      const items = ((await sb('items?select=' + CAMPOS_ITEM + '&project_id=eq.' + encodeURIComponent(p.id) + '&cat=neq.Honorarios&order=id')) || []).filter(x => x.pay_status !== 'Devuelto');
      // mismo orden manual que en la app del estudio (sin orden guardado, el de creación)
      items.sort((a, b) => (a.sort_order == null ? a.id : a.sort_order) - (b.sort_order == null ? b.id : b.sort_order));
      const provs = await proveedoresDe(items);
      const mv = await movimientosDe(p).catch(() => ({ porItem: {}, abonos: [] }));
      const docsRaw = (await sb('logs?select=id,date,title,description,status,category,extra&project_id=eq.' + encodeURIComponent(p.id) + '&category=in.(lamina,render,cotizacion,recorrido)&order=id')) || [];
      const docs = docsRaw.map(d => { let x = {}; try { x = d.extra ? JSON.parse(d.extra) : {}; } catch (e) {} return { d, x }; })
        .filter(o => !o.x.oculto && o.x.url)
        .map(o => ({ id: o.d.id, tipo: o.d.category, titulo: o.d.title || '', nota: o.d.description || '', estado: o.d.status || '', fecha: o.d.date || '', url: o.x.url, pdf: /pdf/i.test(o.x.mime || '') || /\.pdf($|\?)/i.test(o.x.url), espacio: o.x.espacio || '', proveedor: o.x.proveedor || '', version: (o.x.versiones || []).length + 1, anteriores: (o.x.versiones || []).map(v => ({ url: v.url, pdf: /pdf/i.test(v.mime || ''), fecha: v.fecha || '' })) }));
      const resp = (await sb('logs?select=id,date,title,description,responsible,item_id,extra&project_id=eq.' + encodeURIComponent(p.id) + '&category=eq.cliente&order=id.desc&limit=1000')) || [];
      // Fotos de perfil (30-12-2026): la del cliente (ficha del CRM ligada al proyecto) y las del equipo, por nombre
      const fotoCli = (((await sb('crm_clients?select=foto&foto=neq.&proj_ids=cs.' + encodeURIComponent('{"' + p.id + '"}') + '&limit=1').catch(() => null)) || [])[0] || {}).foto || '';
      const fotosEq = {}; (((await sb('perfiles?select=nombre,foto&foto=neq.').catch(() => null)) || [])).forEach(x => { if (x.nombre) fotosEq[String(x.nombre).trim().toLowerCase()] = x.foto; });
      const out = {
        ok: true,
        proyecto: { nombre: p.name || '', cliente: p.client || '', direccion: p.addr || '', inicio: p.start_date || '', facturacion: p.facturacion || '', requisitos: p.requisitos || '', color: p.color || '', portada: p.portada || '' },
        contactos: CONTACTOS,
        seguimiento: eq ? null : await seguimientoDe(p),
        servicio: eq ? null : await servicioDe(p),
        items: agruparPaquetes(anidarObra(items.map(x => ({
          paquete: x.paquete || '', paqueteDet: x.paquete_det === '1', cuando: x.cuando || '', aCargo: x.a_cargo || '', dentroDe: +x.dentro_de || 0,
          id: x.id, cat: x.cat || '', item: x.item || '', proveedor: x.supplier || '', cant: x.qty || 1, precio: x.unit || 0, despacho: +x.ship_cost || 0,
          espacio: x.space || '', specs: x.specs || '', link: x.product_url || '', imagen: x.image_url || '',
          entrega: x.delivery_status || 'Por pedir', estado: x.client_status || '',
          compra: x.order_date ? { fecha: x.order_date, entrega: x.est_delivery || '', orden: x.order_num || '', por: x.delivery_resp === 'Cliente' ? 'cliente' : 'estudio' } : null, grupo: x.opt_group || '', elegida: x.opt_sel === '1', recomendada: x.opt_rec === '1', nota: x.client_note || '',
          pagado: pagadoDe(x, mv.porItem[x.id]), llega: x.est_delivery || '', llego: x.actual_delivery || '', pedido: x.order_date || '',
          instala: x.install_date || '', vence: x.vence || '',
          pagos: [1, 2, 3, 4].filter(n => +x['p' + n + 'amt'] > 0 && x['p' + n + 'date']).map(n => ({ monto: +x['p' + n + 'amt'], fecha: x['p' + n + 'date'] }))
        })))).map(it => { if (!it.paquete || typeof it.paquete === 'string') { delete it.paquete; delete it.paqueteDet; } return it; }),
        plan: await planDe(p, items, mv.abonos).catch(() => []),
        abonos: mv.abonos,
        proveedores: provs,
        documentos: docs,
        respuestas: resp.map(l => {
          let ex = {}; try { ex = l.extra ? JSON.parse(l.extra) : {}; } catch (e) {}
          // autor 'estudio' = respuesta del estudio a un comentario del cliente (respondeA = id del comentario)
          const quien = ex.autor === 'estudio' ? (l.responsible && l.responsible !== 'Estudio Bianco' ? l.responsible : '') : '';
          return { id: l.id, fecha: l.date, itemId: l.item_id || 0, docId: ex.docId || 0, decision: ex.decision || '', comentario: l.description || '', nombre: ex.autor === 'estudio' ? 'Estudio Bianco' : (l.responsible || ''), quien: quien, foto: ex.autor === 'estudio' ? (fotosEq[quien.trim().toLowerCase()] || '') : (ex.obra ? '' : fotoCli), autor: ex.autor || 'cliente', respondeA: +ex.respondeA || 0, at: ex.at || '' };
        })
      };
      // Paquetes: los cuadros de pago y los comentarios de sus productos apuntan a la tarjeta del paquete
      const paqDe = {};
      out.items.forEach(it => { if (it.paquete) { it.paquete.ids.forEach(id => { paqDe[id] = it.id; }); delete it.paquete.ids; } });
      out.plan.forEach(b => { b.items = Array.from(new Set((b.items || []).map(id => paqDe[id] || id))); });
      // Obra con productos dentro: los comentarios de un producto de adentro se ven en la obra, con el nombre del producto
      const porIdIt = {}; items.forEach(x => { porIdIt[x.id] = x; });
      out.respuestas.forEach(r => { const x = porIdIt[r.itemId], pa = x && x.dentro_de && porIdIt[x.dentro_de]; if (pa && !pa.dentro_de && +pa.id !== +x.id) { r.sobre = x.item || ''; r.itemId = pa.id; } });
      out.respuestas.forEach(r => { if (paqDe[r.itemId]) r.itemId = paqDe[r.itemId]; });
      if (eq) {
        // Vista equipo: fuera todo lo de plata y datos de facturación
        out.equipo = true; out.quien = eq.nombre;
        out.proyecto.facturacion = ''; out.plan = []; out.abonos = [];
        // pagEst (0 nada, 1 en parte, 2 completo): solo para que "Por comprar" se vea igual que al cliente, sin montos pagados
        out.items.forEach(it => { const tot = (+it.cant || 1) * (+it.precio || 0) + (+it.despacho || 0); it.pagEst = tot > 0 && it.pagado >= tot ? 2 : it.pagado > 0 ? 1 : 0; it.pagado = 0; it.pagos = []; it.vence = ''; });
      }
      if (obra) {
        // Portal de obra (contratistas y mueblistas): SOLO planos, renders y recorrido 3D. Nada de listado,
        // cotizaciones, precios, pagos, proveedores, comentarios del cliente ni datos de facturación. (02-12-2026)
        return res.status(200).json({
          ok: true, obra: { nombre: obra.nombre || '' },
          proyecto: { nombre: out.proyecto.nombre, cliente: '', direccion: out.proyecto.direccion, inicio: '', facturacion: '', requisitos: '', color: out.proyecto.color, portada: out.proyecto.portada },
          contactos: CONTACTOS.filter(c => !/pagos/i.test(c.area)), seguimiento: null, servicio: null, items: [], plan: [], abonos: [], proveedores: [], respuestas: [],
          documentos: docs.filter(d => ['lamina', 'render', 'recorrido'].indexOf(d.tipo) >= 0).map(d => Object.assign({}, d, { nota: '', estado: '' }))
        });
      }
      return res.status(200).json(out);
    }

    if (req.method === 'POST') {
      let b = req.body || {};
      if (typeof b === 'string') { try { b = JSON.parse(b); } catch (e) { b = {}; } }
      const a = await acceso({ k: b.k, s: b.s, pin: b.pin, ip: String(req.headers['x-forwarded-for'] || '').split(',')[0].trim() });
      if (!a.p) return negar(res, a);
      const p = a.p;
      if (b.accion === 'visita') return await visita(p, limpio(b.nombre, 80), req, res, !!a.obra);
      if (b.accion === 'vistadoc') return await vistaDoc(p, b, res, a.obra);
      // El portal de obra es solo para mirar: no aprueba, no comenta, no registra compras
      if (a.obra) return res.status(403).json({ ok: false, error: 'Este portal es solo para consultar.' });
      if (b.accion === 'fin') return await terminar(p, limpio(b.nombre, 80) || 'Cliente', res);
      if (b.accion === 'compra') return await compra(p, b, res);
      if (b.docId) return await respuestaDoc(p, b, res);
      const decision = DECISIONES.indexOf(b.decision) >= 0 ? b.decision : null;
      if (decision === null) return res.status(400).json({ ok: false, error: 'Respuesta no válida.' });
      const comentario = limpio(b.comentario, 2000), nombre = limpio(b.nombre, 80) || 'Cliente';
      if (!decision && !comentario) return res.status(400).json({ ok: false, error: 'Escribe un comentario o elige una respuesta.' });
      if (decision === 'Cambios solicitados' && !comentario) return res.status(400).json({ ok: false, error: 'Cuéntanos qué cambio quieres.' });
      const itemId = +b.itemId;
      if (!(itemId > 0)) return res.status(400).json({ ok: false, error: 'Producto no válido.' });
      const it = await sb('items?select=id,item,cat,opt_group,paquete&project_id=eq.' + encodeURIComponent(p.id) + '&id=eq.' + itemId + '&limit=1');
      if (!it || !it[0] || it[0].cat === 'Honorarios') return res.status(404).json({ ok: false, error: 'Producto no encontrado.' });
      const prod = it[0], fecha = hoySantiago();
      // Un paquete se ve como un solo producto: el cliente comenta, pero no aprueba ni descarta producto por producto
      if (decision && prod.paquete) return res.status(400).json({ ok: false, error: 'Este paquete lo revisamos contigo. Déjanos un comentario.' });
      if (prod.paquete) prod.item = prod.paquete;

      if (decision) {
        const cambio = { client_status: decision === 'Por revisar' ? '' : decision };
        if (decision === 'Aprobado') { cambio.client_approval_date = fecha; if (prod.opt_group) cambio.opt_sel = '1'; }
        await sb('items?project_id=eq.' + encodeURIComponent(p.id) + '&id=eq.' + itemId, { method: 'PATCH', headers: H({ Prefer: 'return=minimal' }), body: JSON.stringify(cambio) });
        // En un grupo de opciones, aprobar una deja a las demas sin elegir
        if (decision === 'Aprobado' && prod.opt_group) {
          await sb('items?project_id=eq.' + encodeURIComponent(p.id) + '&opt_group=eq.' + encodeURIComponent(prod.opt_group) + '&id=neq.' + itemId, { method: 'PATCH', headers: H({ Prefer: 'return=minimal' }), body: JSON.stringify({ opt_sel: '' }) });
        }
      }
      const titulo = (decision === 'Por revisar' ? 'Cliente deshizo su respuesta' : decision ? 'Cliente: ' + decision : 'Comentario del cliente') + ' · ' + (prod.item || 'producto');
      const log = {
        id: Date.now() * 10 + Math.floor(Math.random() * 10), project_id: p.id, date: fecha, type: 'Nota general',
        title: titulo.slice(0, 200), description: comentario, commits: '', responsible: nombre, due_date: '', status: 'Completada',
        amount: 0, category: 'cliente', item_id: itemId,
        extra: JSON.stringify({ cliente: true, decision: decision, autor: 'cliente', at: new Date().toISOString() })
      };
      await sb('logs', { method: 'POST', headers: H({ Prefer: 'return=minimal' }), body: JSON.stringify(log) });
      return res.status(200).json({ ok: true });
    }

    res.setHeader('Allow', 'GET, POST');
    return res.status(405).json({ ok: false, error: 'Método no permitido' });
  } catch (e) {
    console.error('[portal cliente]', e && e.message);
    return res.status(500).json({ ok: false, error: 'No se pudo completar. Intenta de nuevo en un momento.' });
  }
};
