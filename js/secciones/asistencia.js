/* ===== Sección 3 – Marcas / llegadas tarde / home office / faltas ===== */
Modulos.Asistencia = (() => {
  const EVENTOS = ['Falta', 'Llegada tarde', 'Se retira antes', 'Recupero de horas', 'Horas extra', 'Licencia', 'Home office', 'No marcó'];
  const TIPOS_HO = ['Excepción', 'Premio', 'Otro'];
  // Eventos que piden "Cantidad de horas" (horas y minutos, ej. 1:30)
  const EVENTOS_CON_HORAS = ['Horas extra', 'Recupero de horas'];
  // Columnas del contador por agente (Horas extra muestra el total de horas; el resto, cantidad de registros)
  const CONTADOR = [['Llegada tarde', 'Tarde'], ['Se retira antes', 'Se retira'], ['Falta', 'Faltas'],
    ['Recupero de horas', 'Recupero'], ['Horas extra', 'H. extra'], ['Licencia', 'Licencia'], ['Home office', 'HO'], ['No marcó', 'No marcó']];
  const SUMA_HORAS = 'Horas extra';
  let vista, registros = [];
  let editando = null; // registro que se está corrigiendo (null = registro nuevo)

  async function render(v, s) {
    vista = v;
    editando = null;
    registros = await api('listarAsistencia');
    const conf = Estado.config;
    const activos = conf.agentes.filter(a => a.activo).map(a => a.nombre);
    const todos = [...new Set(conf.agentes.map(a => a.nombre).concat(registros.map(r => r.agente)))].sort();

    v.innerHTML = encabezado(s) + `
      <div class="fila-2">
        <section class="tarjeta">
          <h2 id="as-titulo-form">Nuevo registro</h2>
          ${activos.length ? '' : vacioHtml('No hay agentes activos. Cargalos en Configuración.')}
          <form id="f-asistencia" class="form" autocomplete="off">
            <div class="grid-campos">
              ${campo('Agente', `<select name="agente" required>${opcionesHtml(activos, '', 'Elegí un agente')}</select>`)}
              ${campo('Evento', `<select name="evento" required>${opcionesHtml(EVENTOS, '', 'Elegí un evento')}</select>`)}
              ${campo('Motivo', `<select name="motivo">${opcionesHtml(conf.listas.motivos, '', 'Sin motivo')}</select>`)}
              ${campo('Tipo de HO', `<select name="tipo_ho">${opcionesHtml(TIPOS_HO, '', 'Elegí el tipo')}</select>`, 'solo-ho', true)}
              ${campo('Hora de llegada', '<input type="time" name="hora_llegada">', 'solo-tarde', true)}
              ${campo('Hora de salida', '<input type="time" name="hora_salida">', 'solo-salida', true)}
              ${campo('Cantidad de horas', '<input name="cantidad_horas" placeholder="1:30" inputmode="numeric" pattern="\\d{1,2}(:[0-5]\\d)?" title="Horas y minutos, ej. 1:30">', 'solo-horas', true)}
              ${campo('Desde', `<input type="date" name="desde" required value="${hoyISO()}">`)}
              ${campo('Hasta', `<input type="date" name="hasta" value="${hoyISO()}">`)}
            </div>
            ${campo('Comentario', '<textarea name="comentario" rows="3"></textarea>')}
            <div class="acciones">
              <button class="btn btn-sec" type="button" id="as-cancelar" hidden>Cancelar</button>
              <button class="btn btn-primario" type="submit">Guardar registro</button>
            </div>
          </form>
        </section>
        <section class="tarjeta">
          <div>
            <h2>Contador por agente</h2>
            <p class="nota">Cantidad de registros según el agente y las fechas filtradas en el registro. En horas extra, el total de horas.</p>
          </div>
          <div id="contador" class="contador-envoltura"></div>
        </section>
      </div>
      <section class="tarjeta">
        <div class="titulo-bloque">
          <h2>Registro</h2>
          <div class="acciones">
            <button class="btn btn-sec" type="button" id="as-excel">Exportar a Excel</button>
            <button class="btn btn-sec" type="button" id="ir-rrhh">Reporte semanal para RRHH</button>
          </div>
        </div>
        <form class="grid-campos" id="filtros-asistencia">
          ${campo('Agente', `<select name="agente">${opcionesHtml(todos, '', 'Todos')}</select>`)}
          ${campo('Evento', `<select name="evento">${opcionesHtml(EVENTOS, '', 'Todos')}</select>`)}
          ${campo('Desde', '<input type="date" name="desde">')}
          ${campo('Hasta', '<input type="date" name="hasta">')}
        </form>
        <div id="tabla-asistencia"></div>
      </section>`;

    const form = v.querySelector('#f-asistencia');
    form.evento.addEventListener('change', () => mostrarCamposSegunEvento(form));
    form.desde.addEventListener('change', () => {
      if (!form.hasta.value || form.hasta.value < form.desde.value) form.hasta.value = form.desde.value;
    });
    form.addEventListener('submit', async e => {
      e.preventDefault();
      const datos = leerForm(form);
      const ok = await conBoton(form.querySelector('[type=submit]'), async () => {
        if (editando) await api('editarAsistencia', Object.assign(datos, { id: editando.id }));
        else await api('registrarAsistencia', datos);
        registros = await api('listarAsistencia');
      });
      if (!ok) return;
      aviso(editando ? 'Registro corregido.' : 'Registro guardado.');
      editar(null);
    });
    v.querySelector('#as-cancelar').addEventListener('click', () => editar(null));
    v.querySelector('#filtros-asistencia').addEventListener('input', pintar);
    v.querySelector('#tabla-asistencia').addEventListener('click', async e => {
      const b = e.target.closest('[data-editar], [data-eliminar]');
      if (!b) return;
      const r = registros.find(x => x.id === (b.dataset.editar || b.dataset.eliminar));
      if (b.dataset.editar) { editar(r); return; }
      const ok = await eliminarRegistro('asistencia', r.id, b, `el registro de ${r.agente} (${r.evento}, ${fmtRango(r.desde, r.hasta)})`);
      if (!ok) return;
      registros = registros.filter(x => x.id !== r.id);
      aviso('Registro eliminado.');
      if (editando && editando.id === r.id) editar(null);
      else pintar();
    });

    /** Carga un registro en el formulario para corregirlo (null = vuelve a "Nuevo registro") */
    function editar(r) {
      editando = r;
      form.reset();
      form.querySelectorAll('option[data-inactivo]').forEach(o => o.remove());
      if (r) {
        // Un agente que ya no está activo no figura en la lista: se agrega solo para esta edición
        if (![...form.agente.options].some(o => o.value === r.agente)) {
          form.agente.insertAdjacentHTML('beforeend', `<option value="${esc(r.agente)}" data-inactivo>${esc(r.agente)}</option>`);
        }
        ['agente', 'evento', 'motivo', 'tipo_ho', 'hora_llegada', 'hora_salida', 'cantidad_horas', 'desde', 'comentario']
          .forEach(n => { form[n].value = r[n] || ''; });
        form.hasta.value = r.hasta || r.desde;
      } else form.desde.value = form.hasta.value = hoyISO();
      mostrarCamposSegunEvento(form);
      vista.querySelector('#as-titulo-form').textContent = r ? `Editar registro de ${r.agente}` : 'Nuevo registro';
      form.querySelector('[type=submit]').textContent = r ? 'Guardar cambios' : 'Guardar registro';
      vista.querySelector('#as-cancelar').hidden = !r;
      if (r) form.scrollIntoView({ behavior: 'smooth', block: 'start' });
      pintar();
    }
    v.querySelector('#ir-rrhh').addEventListener('click', () => irA('reportes'));
    v.querySelector('#as-excel').addEventListener('click', exportarExcel);
    pintar();
  }

  function mostrarCamposSegunEvento(form) {
    const evento = form.evento.value;
    form.querySelector('.solo-ho').hidden = evento !== 'Home office';
    form.querySelector('.solo-tarde').hidden = evento !== 'Llegada tarde';
    form.querySelector('.solo-salida').hidden = evento !== 'Se retira antes';
    form.querySelector('.solo-horas').hidden = !EVENTOS_CON_HORAS.includes(evento);
    form.tipo_ho.required = evento === 'Home office';
    form.hora_llegada.required = evento === 'Llegada tarde';
    form.hora_salida.required = evento === 'Se retira antes';
    form.cantidad_horas.required = EVENTOS_CON_HORAS.includes(evento);
  }

  /** "1:30" → 90 minutos; 90 → "1:30" */
  const aMinutos = h => { const [hs, ms] = String(h || '0:00').split(':'); return Number(hs) * 60 + Number(ms || 0); };
  const aHoras = min => Math.floor(min / 60) + ':' + String(min % 60).padStart(2, '0');

  function detalle(r) {
    if (r.tipo_ho) return 'HO: ' + esc(r.tipo_ho);
    if (r.hora_llegada) return 'Llegó <span class="mono">' + esc(r.hora_llegada) + '</span>';
    if (r.hora_salida) return 'Salió <span class="mono">' + esc(r.hora_salida) + '</span>';
    if (r.cantidad_horas) return '<span class="mono">' + esc(r.cantidad_horas) + '</span> h';
    return '';
  }

  /** Filtra por agente, evento y rango (un registro entra si su desde–hasta se superpone con el rango) */
  function filtrar(f, ignorarEvento) {
    return registros.filter(r => {
      const hasta = r.hasta || r.desde;
      return (!f.agente || r.agente === f.agente) &&
        (ignorarEvento || !f.evento || r.evento === f.evento) &&
        (!f.desde || hasta >= f.desde) &&
        (!f.hasta || r.desde <= f.hasta);
    });
  }

  function pintar() {
    const f = leerForm(vista.querySelector('#filtros-asistencia'));
    const filas = filtrar(f, false);
    vista.querySelector('#tabla-asistencia').innerHTML = filas.length ? `
      <div class="tabla-envoltura"><table class="tabla">
        <thead><tr><th>Fecha</th><th>Agente</th><th>Evento</th><th>Motivo</th><th>Detalle</th><th>Comentario</th><th>Registrado</th><th></th></tr></thead>
        <tbody>${filas.map(r => `<tr>
          <td class="mono">${fmtRango(r.desde, r.hasta)}</td>
          <td>${esc(r.agente)}</td>
          <td><span class="pildora">${esc(r.evento)}</span></td>
          <td>${esc(r.motivo) || '<span class="nota">—</span>'}</td>
          <td>${detalle(r)}</td>
          <td class="texto-libre">${esc(r.comentario)}</td>
          <td class="mono nota">${fmtFechaHora(r.registrado_en)}</td>
          <td>${botonesRegistro(r.id)}</td>
        </tr>`).join('')}</tbody>
      </table></div>` : vacioHtml('No hay registros con estos filtros.');

    // El contador usa agente y fechas, pero cuenta todos los eventos (Horas extra suma los minutos)
    const base = filtrar(f, true);
    const porAgente = {};
    base.forEach(r => {
      porAgente[r.agente] = porAgente[r.agente] || {};
      const suma = r.evento === SUMA_HORAS ? aMinutos(r.cantidad_horas) : 1;
      porAgente[r.agente][r.evento] = (porAgente[r.agente][r.evento] || 0) + suma;
    });
    const nombres = Object.keys(porAgente).sort();
    vista.querySelector('#contador').innerHTML = nombres.length ? `
      <div class="contador-fila cab"><span></span>${CONTADOR.map(c => `<span>${c[1]}</span>`).join('')}</div>
      ${nombres.map(n => `<div class="contador-fila">
        <strong>${esc(n)}</strong>
        ${CONTADOR.map(c => {
          const k = porAgente[n][c[0]] || 0;
          const valor = c[0] === SUMA_HORAS && k ? aHoras(k) : k;
          return `<span class="contador-num${k ? '' : ' cero'}" title="${esc(c[0])}">${valor}</span>`;
        }).join('')}
      </div>`).join('')}` : vacioHtml('Sin registros en el período.');
  }

  /** Descarga en Excel el Registro tal como está filtrado (agente, evento y fechas) */
  function exportarExcel() {
    const f = leerForm(vista.querySelector('#filtros-asistencia'));
    const filas = filtrar(f, false);
    if (!filas.length) { aviso('No hay registros con estos filtros para exportar.', 'error'); return; }
    const fecha = iso => (iso ? fmtFecha(iso) : '');
    const filtros = [
      ['Agente', f.agente || 'Todos'],
      ['Evento', f.evento || 'Todos'],
      ['Desde', f.desde ? fecha(f.desde) : 'Sin límite'],
      ['Hasta', f.hasta ? fecha(f.hasta) : 'Sin límite']
    ];
    Xlsx.descargar(`Asistencia ${[f.agente, f.evento, f.desde, f.hasta].filter(Boolean).join(' ') || 'completa'}.xlsx`, [{
      nombre: 'Asistencia',
      filas: [
        ...filtros, [],
        ['Desde', 'Hasta', 'Agente', 'Evento', 'Motivo', 'Tipo de HO', 'Hora de llegada', 'Hora de salida', 'Cantidad de horas', 'Comentario', 'Registrado'],
        ...filas.map(r => [fecha(r.desde), fecha(r.hasta || r.desde), r.agente, r.evento, r.motivo, r.tipo_ho,
          r.hora_llegada, r.hora_salida, r.cantidad_horas, r.comentario, fmtFechaHora(r.registrado_en)])
      ]
    }]);
  }

  return { render };
})();
