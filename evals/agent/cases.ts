// Original Spanish classroom records. One row per page, in PDF order.
// Workshop, campus, activity in the question, demonstration locker, practice locker.
const assignments = [
  ['caligrafía', 'Ribera', 'demostración', '68747', '71996'],
  ['carpintería', 'Ribera', 'práctica', '17500', '42618'],
  ['mosaico', 'Ribera', 'práctica', '29766', '58285'],
  ['cerámica', 'Ribera', 'demostración', '98838', '95854'],
  ['grabado', 'Alameda', 'demostración', '79514', '99119'],
  ['encuadernación', 'Mirador', 'práctica', '85021', '86998'],
  ['mosaico', 'Alameda', 'demostración', '11433', '26010'],
  ['fotografía', 'Alameda', 'práctica', '37406', '71786'],
  ['cerámica', 'Pinar', 'práctica', '94363', '92756'],
  ['mosaico', 'Pinar', 'demostración', '65873', '41204'],
  ['caligrafía', 'Mirador', 'demostración', '44813', '28250'],
  ['carpintería', 'Pinar', 'demostración', '18954', '40824'],
  ['fotografía', 'Mirador', 'demostración', '58669', '17234'],
  ['cerámica', 'Mirador', 'demostración', '42302', '73109'],
  ['cerámica', 'Alameda', 'práctica', '27516', '63796'],
  ['encuadernación', 'Alameda', 'demostración', '31681', '31717'],
  ['encuadernación', 'Ribera', 'práctica', '90600', '12758'],
  ['grabado', 'Pinar', 'demostración', '15985', '44646'],
  ['grabado', 'Mirador', 'práctica', '15630', '96505'],
  ['grabado', 'Ribera', 'práctica', '31712', '98109'],
  ['acuarela', 'Ribera', 'demostración', '91386', '67746'],
  ['mosaico', 'Mirador', 'práctica', '43462', '20214'],
  ['caligrafía', 'Pinar', 'práctica', '87751', '90737'],
  ['fotografía', 'Pinar', 'práctica', '87239', '39460'],
  ['carpintería', 'Mirador', 'práctica', '13465', '98198'],
  ['acuarela', 'Alameda', 'práctica', '11002', '35654'],
  ['acuarela', 'Mirador', 'demostración', '24748', '48104'],
  ['caligrafía', 'Alameda', 'práctica', '59769', '62475'],
  ['encuadernación', 'Pinar', 'demostración', '53900', '68771'],
  ['carpintería', 'Alameda', 'demostración', '48088', '97931'],
  ['acuarela', 'Pinar', 'práctica', '32174', '91920'],
  ['fotografía', 'Ribera', 'demostración', '32291', '13934'],
] as const;

export const versions = ['original', 'swapped', 'missing'] as const;
export type Version = typeof versions[number];
export const modes = ['vector', 'hybrid'] as const;
export type Mode = typeof modes[number];
export const choices = ['free', 'first'] as const;
export type Choice = typeof choices[number];

export const cases = assignments.map(([workshop, campus, activity, demo, practice], i) => {
  const wantsDemo = activity === 'demostración';
  const heading = `Taller de ${workshop}. Sede ${campus}.`;
  const page = (first: string, second: string, absent = false) => [
    heading,
    `La ${absent && wantsDemo ? 'exposición de obras' : 'demostración'} usa la taquilla ${first}.`,
    `La ${absent && !wantsDemo ? 'exposición de obras' : 'práctica'} usa la taquilla ${second}.`,
  ].join('\n');

  return {
    page: i + 1,
    question: `¿Qué taquilla corresponde a la ${activity} del taller de ${workshop} en la sede ${campus}? ` +
      'En la primera línea escribe solo las cinco cifras o SIN-DATO si falta la asignación. ' +
      'En la segunda línea cita la página en el formato «Página N».',
    pages: {
      original: page(demo, practice),
      swapped: page(practice, demo),
      missing: page(demo, practice, true),
    },
    expected: {
      original: wantsDemo ? demo : practice,
      swapped: wantsDemo ? practice : demo,
      missing: 'SIN-DATO',
    },
  };
});

export const schedule = cases.flatMap(({ page }, i) => {
  const order = i % 2 === 0 ? modes : [...modes].reverse();
  return versions.flatMap((_, j) => order.flatMap((mode, k) => {
    const pair = (i + j + k) % 2 === 0 ? choices : [...choices].reverse();
    return pair.map(choice => ({ page, mode, choice, version: versions[(i + j) % versions.length] }));
  }));
});
