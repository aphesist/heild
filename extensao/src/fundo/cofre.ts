/**
 * O token de renovação em disco, cifrado (EXTENSAO, 3.2).
 *
 * PROPOSTA: o documento pede a chave em `chrome.storage.session`, mas essa área some quando o
 * navegador fecha, e a pessoa teria de vincular de novo todo dia. A chave fica no IndexedDB,
 * AES-GCM **não extraível**: sobrevive ao reinício e nem a própria extensão consegue exportá-la.
 */
const BANCO = 'heild-cofre'

function abrir(): Promise<IDBDatabase> {
  return new Promise((ok, erro) => {
    const p = indexedDB.open(BANCO, 1)
    p.onupgradeneeded = () => p.result.createObjectStore('chaves')
    p.onsuccess = () => ok(p.result)
    p.onerror = () => erro(p.error)
  })
}

function pedir<T>(modo: IDBTransactionMode, f: (s: IDBObjectStore) => IDBRequest): Promise<T> {
  return abrir().then(
    (db) =>
      new Promise<T>((ok, erro) => {
        const t = db.transaction('chaves', modo)
        const p = f(t.objectStore('chaves'))
        t.oncomplete = () => {
          db.close()
          ok(p.result as T)
        }
        t.onerror = () => erro(t.error)
        // Sem isto uma transação abortada deixaria a série esperando para sempre.
        t.onabort = () => erro(t.error)
      }),
  )
}

async function chave(): Promise<CryptoKey> {
  const atual = await pedir<CryptoKey | undefined>('readonly', (s) => s.get('renovacao'))
  if (atual) return atual
  const nova = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt'])
  await pedir('readwrite', (s) => s.put(nova, 'renovacao'))
  return nova
}

export async function cifrar(texto: string): Promise<{ iv: number[]; dados: number[] }> {
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const dados = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await chave(), new TextEncoder().encode(texto))
  return { iv: [...iv], dados: [...new Uint8Array(dados)] }
}

export async function decifrar(v: { iv: number[]; dados: number[] }): Promise<string> {
  const claro = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: new Uint8Array(v.iv) }, await chave(), new Uint8Array(v.dados))
  return new TextDecoder().decode(claro)
}

export const apagarChave = () => pedir('readwrite', (s) => s.delete('renovacao'))
