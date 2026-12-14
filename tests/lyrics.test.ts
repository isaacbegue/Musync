import { expect, it } from 'vitest';
import { parseLrc } from '../src/services/lyrics';
it('interpreta varios tiempos, offset, líneas vacías y orden', () => {
  expect(parseLrc('[offset:+500]\n[01:01.20][00:03.00]Hola\n[00:05.00]\n[00:99]incorrecto')).toEqual([{time:3.5,text:'Hola'},{time:5.5,text:''},{time:61.7,text:'Hola'}]);
});
it('texto sin sincronía no se inventa tiempos',()=>expect(parseLrc('letra sin tiempos')).toEqual([]));
