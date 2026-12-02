/**
 * Reportes de 3CX que llegan por mail (programados en la consola de 3CX).
 * Busca en el Gmail de la cuenta del panel los adjuntos .csv, guarda cada archivo en la carpeta
 * "Torre de control – Reportes 3CX" y lo registra en la hoja "reportes_3cx" para no volver a leerlo.
 * Cada reporte se reconoce por su NOMBRE en la consola de 3CX (ver REPORTES_3CX); las columnas
 * solo se usan como control. Usa el servicio avanzado de Gmail (solo lectura).
 */

const NOMBRE_CARPETA_3CX = 'Torre de control – Reportes 3CX';
// Se buscan los mails de los últimos días (los ya leídos se saltean)
const DIAS_BUSQUEDA_MAILS = 30;

/**
 * Reportes programados en la consola de 3CX: nombre del reporte (sin espacios, tildes ni mayúsculas,
 * como llega en el nombre del adjunto) → qué es. Si se renombra o se crea un reporte en 3CX, se cambia acá.
 * Un reporte que no está en esta lista no se usa: aparece como "no reconocido" en Llamadas y conexión.
 */
const REPORTES_3CX = {
  porcentajedellamadasatendidas: 'atendidas',          // % de atendidas del día anterior
  porcentajedeatendidasmesacumulado: 'atendidas_mes',  // % de atendidas del mes, hasta el día anterior
  conexiondeagentes: 'conexion',                       // historial de conexión del día anterior
  salientespordia: 'salientes',                        // salientes del día anterior
  salientesmesacumulado: 'salientes_mes'               // salientes del mes (no se usa)
};
const TIPOS_REPORTE_3CX = ['atendidas', 'atendidas_mes', 'conexion', 'salientes', 'salientes_mes'];
// Columnas que tiene que traer cada tipo (los acumulados tienen las mismas que el del día)
const COLUMNAS_DEL_TIPO_3CX = { atendidas_mes: 'atendidas', salientes_mes: 'salientes' };

/** "Porcentajedellamadasatendidas_0212_rw7ZFB5N.csv" → "porcentajedellamadasatendidas" */
function claveReporte3CX_(adjunto) {
  return String(adjunto || '').replace(/_\d{4}_[^_]*\.csv$/i, '').replace(/\.csv$/i, '')
    .toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z]/g, '');
}

/**
 * Qué es un reporte guardado: por el nombre si llegó por mail; el tipo guardado si se subió a mano.
 * Devuelve '' si el nombre no está en REPORTES_3CX o si sus columnas no corresponden a ese tipo.
 */
function tipoGuardado3CX_(f) {
  if (f.mensaje_id.indexOf('manual:') === 0) return f.tipo;
  const tipo = REPORTES_3CX[claveReporte3CX_(f.adjunto)];
  if (!tipo) return '';
  return (COLUMNAS_DEL_TIPO_3CX[tipo] || tipo) === f.tipo ? tipo : '';
}

function obtenerCarpeta3CX_() {
  const props = PropertiesService.getScriptProperties();
  const id = props.getProperty('ID_CARPETA_3CX');
  if (id) return DriveApp.getFolderById(id);
  const carpeta = DriveApp.createFolder(NOMBRE_CARPETA_3CX);
  props.setProperty('ID_CARPETA_3CX', carpeta.getId());
  return carpeta;
}

/** Reconoce el reporte por los encabezados de la primera línea */
function tipoReporte3CX_(texto) {
  const enc = texto.split(/\r?\n/)[0] || '';
  if (enc.indexOf('Queue') >= 0 && enc.indexOf('Calls Answered') >= 0) return 'atendidas';
  if (enc.indexOf('Logged In') >= 0 && enc.indexOf('Logged Out') >= 0) return 'conexion';
  if (enc.indexOf('Call Time') >= 0 && enc.indexOf('Direction') >= 0) return 'salientes';
  return '';
}

/**
 * Fecha de los datos del archivo: la primera fecha que aparece en el CSV
 * (Day en conexión, Call Time en salientes). El de atendidas no trae fechas:
 * se toma el día anterior al mail, porque el reporte programado es del día anterior.
 */
function fechaDatos3CX_(tipo, texto, fechaMail) {
  const fechas = texto.match(/^\d{4}-\d{2}-\d{2}/gm) || [];
  if (tipo !== 'atendidas' && fechas.length) return fechas.sort()[0];
  return sumarDias_(fechaMail, -1);
}

/** Adjuntos .csv de un mensaje (recorre las partes anidadas) */
function adjuntosCsv_(parte, lista) {
  lista = lista || [];
  if (!parte) return lista;
  if (parte.filename && /\.csv$/i.test(parte.filename) && parte.body && parte.body.attachmentId) {
    lista.push({ nombre: parte.filename, adjuntoId: parte.body.attachmentId });
  }
  (parte.parts || []).forEach(p => adjuntosCsv_(p, lista));
  return lista;
}

/**
 * Gmail entrega el adjunto en base64 "web safe" y a veces sin el relleno final ("="),
 * que Utilities no acepta: se pasa a base64 común con relleno. Si ya viene en bytes, se usa tal cual.
 */
function decodificarAdjunto_(datos) {
  if (typeof datos !== 'string') return datos;
  let b64 = datos.replace(/\s/g, '').replace(/-/g, '+').replace(/_/g, '/');
  while (b64.length % 4) b64 += '=';
  return Utilities.base64Decode(b64);
}

/**
 * Lee los mails nuevos con reportes de 3CX y guarda sus adjuntos. Devuelve el estado.
 * Solo la ejecuta el activador de la mañana (y probarLecturaMails3CX desde el editor):
 * las pantallas y los otros sistemas leen lo guardado en la base, nunca Gmail.
 */
function importarReportes3CX() {
  const lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    const leidos = {}, mensajesLeidos = {};
    let ultimoMail = '';
    leerFilas_('reportes_3cx').forEach(f => {
      leidos[f.mensaje_id + '|' + f.adjunto] = true;
      mensajesLeidos[f.mensaje_id] = true;
      if (f.mensaje_id.indexOf('manual:') !== 0 && f.fecha_mail > ultimoMail) ultimoMail = f.fecha_mail;
    });
    // Se buscan solo los mails llegados desde el último leído (con 2 días de margen); la primera vez, los últimos 30 días
    const desde = ultimoMail ? 'after:' + sumarDias_(ultimoMail.slice(0, 10), -2).replace(/-/g, '/') : 'newer_than:' + DIAS_BUSQUEDA_MAILS + 'd';
    const respuesta = Gmail.Users.Messages.list('me', { q: 'has:attachment filename:csv ' + desde, maxResults: 50 });
    const nuevos = [];
    // Los que ya están en la base no se vuelven a abrir
    (respuesta.messages || []).filter(m => !mensajesLeidos[m.id]).forEach(m => {
      const mensaje = Gmail.Users.Messages.get('me', m.id);
      const fechaMail = Utilities.formatDate(new Date(Number(mensaje.internalDate)), ZONA, 'yyyy-MM-dd HH:mm:ss');
      adjuntosCsv_(mensaje.payload).forEach(a => {
        if (leidos[m.id + '|' + a.nombre]) return;
        const datos = Gmail.Users.Messages.Attachments.get('me', m.id, a.adjuntoId).data;
        const bytes = decodificarAdjunto_(datos);
        const texto = Utilities.newBlob(bytes).getDataAsString('UTF-8').replace(/^﻿/, '');
        const tipo = tipoReporte3CX_(texto);
        const fila = {
          id: nuevoId_(), registrado_en: ahora_(), mensaje_id: m.id, adjunto: a.nombre,
          fecha_mail: fechaMail, tipo: tipo || 'no es de 3CX', fecha_datos: '', archivo_id: ''
        };
        if (tipo) {
          fila.fecha_datos = fechaDatos3CX_(tipo, texto, fechaMail.slice(0, 10));
          const archivo = obtenerCarpeta3CX_().createFile(Utilities.newBlob(bytes, 'text/csv', tipo + ' ' + fila.fecha_datos + ' ' + a.nombre));
          fila.archivo_id = archivo.getId();
        }
        nuevos.push(fila);
      });
    });
    agregarFilas_('reportes_3cx', nuevos);
    PropertiesService.getScriptProperties().setProperty('ULTIMA_LECTURA_3CX', ahora_());
    return estadoReportes3CX_();
  } finally {
    lock.releaseLock();
  }
}

/* ---------- Lectura automática: activador diario a las 07:30 y a las 09:00 (por si el mail se atrasa) ---------- */

const HORAS_LECTURA_3CX = [[7, 30], [9, 0]];
const VERSION_ACTIVADOR_3CX = '1';

/** La ejecuta el activador. Si falla, deja el error guardado para mostrarlo en Llamadas y conexión. */
function leerMails3CXProgramado() {
  const props = PropertiesService.getScriptProperties();
  try {
    inicializarBase_();
    importarReportes3CX();
    props.deleteProperty('ERROR_LECTURA_3CX');
  } catch (e) {
    props.setProperty('ERROR_LECTURA_3CX', ahora_() + ' · ' + (e.message || e));
  }
}

/** Crea los activadores la primera vez que se piden reportes (la web app corre con la cuenta del panel) */
function asegurarActivadorMails3CX_() {
  const props = PropertiesService.getScriptProperties();
  if (props.getProperty('ACTIVADOR_MAILS_3CX') === VERSION_ACTIVADOR_3CX) return;
  ScriptApp.getProjectTriggers()
    .filter(t => t.getHandlerFunction() === 'leerMails3CXProgramado')
    .forEach(t => ScriptApp.deleteTrigger(t));
  HORAS_LECTURA_3CX.forEach(([h, m]) => ScriptApp.newTrigger('leerMails3CXProgramado')
    .timeBased().everyDays(1).atHour(h).nearMinute(m).inTimezone(ZONA).create());
  props.setProperty('ACTIVADOR_MAILS_3CX', VERSION_ACTIVADOR_3CX);
}

function estadoReportes3CX_() {
  const ultimo = {}, noReconocidos = {}, mesesAcumulado = {};
  const desdeAvisos = sumarDias_(hoy_(), -DIAS_BUSQUEDA_MAILS);
  leerFilas_('reportes_3cx').forEach(f => {
    const tipo = tipoGuardado3CX_(f);
    if (tipo) {
      if (!ultimo[tipo] || f.fecha_mail > ultimo[tipo].fecha_mail) ultimo[tipo] = f;
      // Meses con acumulado de atendidas (el mail del día 1 ya trae el mes nuevo vacío: no cuenta)
      if (tipo === 'atendidas_mes' && f.fecha_mail.slice(8, 10) !== '01') mesesAcumulado[f.fecha_mail.slice(0, 7)] = true;
    } else if (f.archivo_id && f.fecha_mail.slice(0, 10) >= desdeAvisos) {
      // Reporte de 3CX (por sus columnas) cuyo nombre no está en REPORTES_3CX: no se usa y se avisa
      const nombre = f.adjunto.replace(/_\d{4}_[^_]*\.csv$/i, '');
      if (!noReconocidos[nombre] || f.fecha_mail > noReconocidos[nombre]) noReconocidos[nombre] = f.fecha_mail;
    }
  });
  return {
    no_reconocidos: Object.keys(noReconocidos).sort().map(n => ({ nombre: n, ultimo_mail: noReconocidos[n] })),
    meses_acumulado: Object.keys(mesesAcumulado).sort().reverse(),
    horarios_lectura: HORAS_LECTURA_3CX.map(([h, m]) => String(h).padStart(2, '0') + ':' + String(m).padStart(2, '0')),
    lectura_automatica: PropertiesService.getScriptProperties().getProperty('ACTIVADOR_MAILS_3CX') === VERSION_ACTIVADOR_3CX,
    ultima_lectura: PropertiesService.getScriptProperties().getProperty('ULTIMA_LECTURA_3CX') || '',
    ultimo_por_tipo: TIPOS_REPORTE_3CX.map(t => ({
      tipo: t, fecha_mail: ultimo[t] ? ultimo[t].fecha_mail : '', fecha_datos: ultimo[t] ? ultimo[t].fecha_datos : ''
    }))
  };
}

/**
 * Devuelve el contenido de los reportes guardados cuyos datos caen en el período.
 * No entra a Gmail: los mails los lee el activador de la mañana. Lo usan Llamadas, Campañas y Liga CX.
 * tipos: lista opcional para pedir solo algunos (ej: ['salientes']).
 */
function reportes3CXDelPeriodo(d) {
  const desde = fechaISO_(d.desde, 'desde');
  const hasta = fechaISO_(d.hasta, 'hasta');
  const tipos = d.tipos && d.tipos.length ? d.tipos : TIPOS_REPORTE_3CX;
  try { asegurarActivadorMails3CX_(); } catch (e) { /* si no se pudo crear, se reintenta en el próximo pedido */ }
  const estado = estadoReportes3CX_();
  const fallo = PropertiesService.getScriptProperties().getProperty('ERROR_LECTURA_3CX');
  const errorLectura = fallo ? 'Falló la lectura automática de los mails (' + fallo + ').' : '';
  const archivos = leerFilas_('reportes_3cx')
    .map(f => Object.assign({}, f, { tipo: tipoGuardado3CX_(f) }))
    .filter(f => f.tipo && tipos.indexOf(f.tipo) >= 0 && f.fecha_datos >= desde && f.fecha_datos <= hasta && f.archivo_id)
    .sort((a, b) => (a.fecha_datos + a.fecha_mail).localeCompare(b.fecha_datos + b.fecha_mail))
    .map(f => ({
      id: f.id, tipo: f.tipo, fecha_datos: f.fecha_datos, fecha_mail: f.fecha_mail, nombre: f.adjunto,
      manual: f.mensaje_id.indexOf('manual:') === 0,
      texto: DriveApp.getFileById(f.archivo_id).getBlob().getDataAsString('UTF-8').replace(/^﻿/, '')
    }));
  return { estado: estado, error: errorLectura, archivos: archivos, firma_guardada: firmaGuardada_(d.claveFirma) };
}

/**
 * Guarda un CSV de salientes subido a mano desde el panel, junto a los que llegan por mail.
 * Un archivo puede abarcar varios días o meses: se registra una fila por mes, con la primera fecha
 * de ese mes, así aparece en el período de cada mes que cubre. El mismo archivo subido dos veces no se repite.
 */
function subirReporte3CX(d) {
  const texto = String(d.texto || '').replace(/^﻿/, '');
  const nombre = texto_(d.nombre, 200) || 'salientes.csv';
  if (tipoReporte3CX_(texto) !== 'salientes') throw new Error(nombre + ' no es un reporte de salientes de 3CX (columnas Call Time, Direction, From, To).');
  const huella = Utilities.base64Encode(Utilities.computeDigest(Utilities.DigestAlgorithm.MD5, texto, Utilities.Charset.UTF_8));
  const mensajeId = 'manual:' + huella;
  const lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    const previas = leerFilas_('reportes_3cx').filter(f => f.mensaje_id === mensajeId);
    if (previas.length) return { nombre: nombre, repetido: true, meses: previas.map(f => f.fecha_datos.slice(0, 7)) };
    const primeraPorMes = {};
    (texto.match(/^\d{4}-\d{2}-\d{2}/gm) || []).forEach(f => {
      const mes = f.slice(0, 7);
      if (!primeraPorMes[mes] || f < primeraPorMes[mes]) primeraPorMes[mes] = f;
    });
    const meses = Object.keys(primeraPorMes).sort();
    if (!meses.length) throw new Error(nombre + ' no tiene llamadas con fecha.');
    const archivo = obtenerCarpeta3CX_().createFile(Utilities.newBlob(texto, 'text/csv', 'salientes ' + meses[0] + ' (subido a mano) ' + nombre));
    const ahora = ahora_();
    agregarFilas_('reportes_3cx', meses.map(m => ({
      id: nuevoId_(), registrado_en: ahora, mensaje_id: mensajeId, adjunto: nombre, fecha_mail: ahora,
      tipo: 'salientes', fecha_datos: primeraPorMes[m], archivo_id: archivo.getId()
    })));
    return { nombre: nombre, repetido: false, meses: meses };
  } finally {
    lock.releaseLock();
  }
}

/* ---------- Firmas: evitan guardar dos veces el mismo resultado ---------- */

function firmaGuardada_(clave) {
  return clave ? PropertiesService.getScriptProperties().getProperty('FIRMA_' + texto_(clave, 200)) || '' : '';
}
function guardarFirma_(clave, firma) {
  if (clave && firma) PropertiesService.getScriptProperties().setProperty('FIRMA_' + texto_(clave, 200), texto_(firma, 8000));
}

/**
 * Para ejecutar una vez desde el editor: autoriza el permiso de lectura de Gmail
 * y muestra en el registro qué reportes encontró.
 */
function probarLecturaMails3CX() {
  inicializarBase_();
  const estado = importarReportes3CX();
  Logger.log(JSON.stringify(estado, null, 2));
}
