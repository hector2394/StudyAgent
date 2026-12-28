import { chunkPages } from '../../lib/ai/chunker';

const projects = [
  {
    name: 'Acústica del teatro Plata',
    series: 'TE',
    visits: ['anfiteatro', 'patio de butacas', 'palco este', 'palco oeste',
      'escenario', 'vestíbulo', 'foso', 'galería'],
    minutes: [37, 22, 43, 16, 29, 48, 34, 51],
    objective: 'Distinguir la reverberación de la sala del ruido que entra por las puertas laterales.',
  },
  {
    name: 'Iluminación del archivo Nube',
    series: 'AR',
    visits: ['depósito norte', 'sala de mapas', 'mostrador', 'pasillo central',
      'cubierta', 'escalera', 'sala de lectura', 'taller'],
    minutes: [32, 19, 47, 21, 54, 28, 41, 13],
    objective: 'Comparar la luz directa de las ventanas con el reflejo difuso de las paredes.',
  },
  {
    name: 'Vibración de la estación Olmo',
    series: 'OL',
    visits: ['andén sur', 'andén norte', 'pasarela', 'entrada',
      'taquilla', 'sala de espera', 'túnel', 'terraza'],
    minutes: [46, 25, 38, 17, 44, 53, 26, 31],
    objective: 'Separar el paso de los trenes de la oscilación debida al movimiento de viajeros.',
  },
];

const protocol = [
  'Antes del recorrido se fijó un punto de referencia en el suelo. La cara del instrumento que lleva el indicador quedó orientada hacia el pasillo. El plano recoge la posición del trípode para que el siguiente turno la pueda repetir.',
  'La libreta distingue el tiempo efectivo del tiempo de preparación. El reloj se puso en marcha al cerrar la primera lectura estable y se paró al dar por aceptada la última. Las pausas para mover el equipo se anotaron en otra hoja.',
  'Se dejó libre el acceso habitual del público. En los intervalos con mucho tránsito, la persona a cargo de la libreta marcó el margen con un círculo. Así se puede estudiar la serie completa o limitar el análisis a las horas tranquilas.',
  'La primera revisión comprobó la continuidad de las anotaciones. Los registros con tachaduras se cotejaron con la copia del instrumento antes de admitirlos. En caso de duda se conservó el valor de origen junto a la observación de campo.',
  'Al cambiar de turno se comprobó el nivel del soporte y se fotografió el montaje desde el lateral. Una variación del encuadre hace difícil comparar fotografías, pero no cambia por sí sola el valor medido por el equipo.',
  'La duración admitida es el dato que determina el reparto de tiempo en la próxima visita. El código local distingue la toma válida de sus ensayos previos. Una cifra sin su código no permite localizar el tramo en el archivo.',
  'Se prepararon dos copias del parte. La de consulta contiene el croquis y las condiciones del entorno. La segunda conserva la secuencia completa de lecturas. El equipo de revisión necesita ambas para decidir si repite la visita.',
  'El parte se cerró con una comprobación cruzada entre turnos. Las mediciones se archivan por ubicación y en el orden en que se recorrió el edificio. Las notas comunes describen el método y no añaden duración a la toma de esta página.',
];

export const reports = (rotate: boolean) => projects.map(({ name, series, visits, minutes, objective }) => {
  const facts = visits.map((site, i) => ({
    site,
    id: `${series}-${i + 11}`,
    minutes: minutes[(i + Number(rotate)) % minutes.length],
  }));
  const pages = facts.map(({ site, id, minutes }, i) => {
    const paragraphs = [...protocol];
    paragraphs.splice((i * 5) % 9, 0,
      `Resultado de ${site}. La toma ${id} duró ${minutes} minutos. Es el intervalo definitivo de ${site}.`);
    return { pageNumber: i + 1, text: [name, site, objective, ...paragraphs].join('\n\n') };
  });
  return { name, facts, chunks: chunkPages(pages).map(row => row.content) };
});
