/**
 * O CORS do bucket. Sem argumento, só mostra a regra montada com HEILD_ORIGENS e HEILD_ORIGENS_EXTENSAO;
 * com `--aplicar`, grava no armazenamento configurado (HEILD_OBJETOS). Uso: npm run cors -w @heild/arquivos
 */
import { corsEmXml, recursosDoAmbiente, regrasDeCors } from '../src/index.ts'

const regras = regrasDeCors()
console.log(corsEmXml(regras).replace(/></g, '>\n<'))
if (process.argv.includes('--aplicar')) {
  await recursosDoAmbiente().objetos.definirCors(regras)
  console.log('Regra gravada no bucket.')
}
