/** O termo de ciência (05, 10.1): um texto só, para a plataforma e para o vínculo da extensão. */

/** A versão do termo; o servidor recusa o vínculo se a dele for outra (TERMO_EXTENSAO). */
export const VERSAO_TERMO = '2026-11-07'

export function TextoDoTermo() {
  return (
    <div className="flex flex-col gap-4 text-sm leading-relaxed">
      <p>
        <strong className="font-medium">Para quê:</strong> saber quanto cada cliente custa ao escritório com o mínimo de esforço. O registro automático faz quase tudo: você confirma o que o sistema deduziu e vê os seus dados primeiro. O que foi feito fora do sistema (uma ligação, uma guia no portal) você pode lançar à mão, com o tempo padrão do escritório já preenchido.
      </p>
      <div>
        <p className="font-medium">O que é registrado</p>
        <ul className="text-muted-foreground list-disc pl-5">
          <li>As ações na plataforma (abrir tarefa, responder conversa, emitir guia), com hora e cliente.</li>
          <li>O que você lançar à mão, marcado como lançamento manual, separado do que foi captado sozinho.</li>
          <li>Com a extensão: um sinal por minuto de que você está ativo num portal da lista, e o CNPJ do cliente que o portal mostra. A extensão lê a página só para achar esse identificador; o conteúdo não sai do seu navegador.</li>
          <li>Tarefas dos sistemas contábeis conectados e arquivos salvos na pasta do cliente.</li>
        </ul>
      </div>
      <div>
        <p className="font-medium">O que nunca é registrado</p>
        <p className="text-muted-foreground">Tela, teclas, mouse, câmera, microfone, localização, programas abertos, sites fora da lista, formulários, senhas, certificados e mensagens para fins de tempo.</p>
      </div>
      <div>
        <p className="font-medium">Quem vê</p>
        <p className="text-muted-foreground">Você vê tudo o que tem o seu nome. O Gestor vê as horas do setor que gere. O custo-hora, só o Administrador. Não existe ranking de produtividade.</p>
      </div>
      <p className="text-muted-foreground">
        Os sinais brutos ficam 90 dias; as sessões, pelo prazo de guarda do escritório. O Timesheet <strong className="text-foreground font-medium">não substitui o controle de ponto</strong>. Você pode contestar qualquer sessão e pausar a extensão quando quiser, sem aviso a ninguém.
      </p>
    </div>
  )
}
