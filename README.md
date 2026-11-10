# WhatsApp Web Autonomous Extension & Dataset Exporter

Extensão de navegador (Google Chrome/Chromium Manifest V3) que roda **100% dentro do navegador**, integrada nativamente ao WhatsApp Web. Conta com **Botão Master Liga/Desliga** para controlar quando outros programas (n8n, scripts Python, CRMs e agentes de IA) podem enviar e receber mensagens, além de exportar o histórico integral de conversas em formato **JSON estruturado** e banco de dados **SQLite WASM** em memória.

---

## 📚 Documentação Técnica Completa (Para Agentes de Código, Harnesses e Desenvolvedores)

Este repositório possui documentação arquitetural e técnica exaustiva para permitir a evolução contínua com o menor índice de erros possível:

| Documento | Conteúdo Principal |
|---|---|
| **[ARCHITECTURE.md](./ARCHITECTURE.md)** | Topologia do monorepo, separação dos mundos `MAIN` e `ISOLATED` do MV3, fluxo de dados e diagrama de sequência. |
| **[AGENT_INSTRUCTIONS.md](./AGENT_INSTRUCTIONS.md)** | **Leitura obrigatória para LLMs e Code Agents**: As 10 regras inegociáveis, convenções de código e restrições de build. |
| **[API_SPECIFICATION.md](./API_SPECIFICATION.md)** | Contratos de dados IPC, payloads de Webhook de saída (Push), Polling de entrada (Pull), endpoints REST e Schema SQLite com a View `v_faq_turnos`. |
| **[INTEGRATION_API.md](./INTEGRATION_API.md)** | **API de integração para programas externos** (otimizada para LLMs): contratos canônicos de envio, os 4 canais (Polling, Bridge REST/WS, Webhook, WS externo), exemplos curl/Python/JS e semântica anti-ban. |
| **[TROUBLESHOOTING.md](./TROUBLESHOOTING.md)** | Catálogo de erros conhecidos, causas raízes solucionadas (erros de Webpack, import em content scripts, 9º dígito) e procedimentos de resolução. |

---

## ⚡ 100% Autônomo: Tudo Roda Dentro da Extensão

Você **não precisa rodar servidores adicionais no terminal** para usar as funcionalidades:
- **Disparo Humano Direto**: Envie mensagens com digitação simulada diretamente pelo popup da extensão.
- **Envio de Anexos**: Imagens, vídeos, áudios, documentos e stickers (via `url` http(s) ou `base64`) pelas APIs de integração, com a mesma fila anti-ban.
- **Exportação SQLite WASM em Memória**: Criação de banco de dados `.sqlite` e visualização de pares de FAQ (`v_faq_turnos`) rodando direto no browser via WebAssembly (`sql.js`).
- **Anonimização LGPD/GDPR**: Sanitização instantânea de CPF, e-mail, telefone e cartão de crédito antes da exportação.
- **Botão Master Liga / Desliga**: Controle total de quando a extensão aceita conexões externas.

---

## 🔘 Botão Liga / Desliga da Integração (Master Switch)

No topo do popup da extensão, você encontra o interruptor **Integração com Outros Programas**:

```text
┌────────────────────────────────────────────────────────┐
│  ⚡ Integração com Outros Programas                     │
│  [ LIGADO 🟢 ]                                         │
│  Status: LIGADO (Ativo para automações e scripts)     │
└────────────────────────────────────────────────────────┘
```

- **🟢 LIGADO**:
  - Habilita o recebimento e envio de mensagens por aplicações externas.
  - Ativa o **Webhook de Saída (Push)**: a extensão envia um `POST` com os dados da mensagem recebida para o seu n8n/webhook.
  - Ativa o **Polling de Entrada (Pull)**: a extensão consulta seu script local/servidor a cada $N$ segundos buscando mensagens para enviar com digitação humana.
- **⚪ DESLIGADO**:
  - Corta imediatamente qualquer comunicação externa.
  - Nenhum webhook é disparado e nenhum script consegue comandar o WhatsApp.
  - Operação 100% manual e segura para o usuário.

---

## 🔌 Como Integrar com Seus Programas

Na aba **Integração & APIs** do popup da extensão:

### 1. Receber Mensagens no seu Programa (Webhook Push)
Configure o campo **Webhook de Saída** com a URL do seu sistema (ex: `http://localhost:5678/webhook/wa-receive` no n8n ou script Python).
Toda mensagem recebida no WhatsApp será enviada para o seu endpoint:

```json
{
  "event": "message.received",
  "timestamp": 1710000000000,
  "data": {
    "id": "false_5511999998888@c.us_3EB0...",
    "chatId": "5511999998888@c.us",
    "from": "5511999998888@c.us",
    "to": "5511900000000@c.us",
    "body": "Qual o horário de atendimento?",
    "datetime": "2025-01-01T12:00:00.000Z",
    "fromMe": false,
    "isGroup": false
  }
}
```

### 2. Enviar Mensagens do seu Programa (Polling Pull)
Configure o campo **Polling de Entrada** com uma URL do seu backend/script (ex: `http://localhost:5000/api/mensagens-pendentes`).
A extensão fará `GET` periódico neste endpoint. Basta o seu programa responder com uma lista:

```json
{
  "messages": [
    {
      "to": "5511999998888",
      "message": "Olá! Seu pedido já saiu para entrega.",
      "priority": "normal",
      "simulateTyping": true
    },
    {
      "to": "5511999998888",
      "attachment": {
        "url": "https://meusite.com/nota-fiscal-1042.pdf",
        "mimetype": "application/pdf",
        "filename": "nota-fiscal-1042.pdf",
        "caption": "Segue a nota fiscal do pedido #1042."
      }
    }
  ]
}
```
A extensão recolhe as mensagens, abre a conversa sem recarregar o site, digita com comportamento humano e despacha com segurança anti-ban.

> **📎 Anexos** — no lugar de (ou junto com) `message`, envie `attachment`. Use `url` (http/https) **ou** `base64` (com/sem prefixo `data:`), mais `mimetype`, `filename`, `caption` e `type` (`auto-detect` \| `image` \| `video` \| `audio` \| `document` \| `sticker`; `isPtt: true` para áudio de voz). O mesmo formato vale para o endpoint `POST /api/messages/send` do Bridge e para os comandos `SEND_MESSAGE` via WebSocket.

---

## 🛡️ Motor de Humanização e Anti-Ban

- **Simulação de Digitação Humana**: Velocidade dinâmica baseada em WPM com jitter gaussiano ($\pm 20\%$) e eventos de teclado reais.
- **Intervalos Orgânicos**: 4 a 12s para o mesmo destinatário; 8 a 22s entre destinatários distintos em envios automatizados.
- **Semáforo Anti-Ban com Janela Deslizante**:
  - Verde: Normal (<80% da cota)
  - Amarelo: Alerta (>80% da cota horária — dobra as pausas preventivamente)
  - Vermelho: Bloqueio temporário até a próxima janela
- **Dead-Letter Queue (DLQ)**: Armazena mensagens com 3 falhas consecutivas para não travar os envios subsequentes.
- **Pausa de Emergência**: Botão com 1 clique para congelar toda a fila instantaneamente.

---

## 🗄️ Exportador de Conversas SQLite & JSON para RAG

Gera bancos de dados diretamente na memória do navegador via WebAssembly:
- **Tabelas**: `chats`, `messages` com índices otimizados.
- **View Automática `v_faq_turnos`**: Junta mensagens citadas (`quoted_msg_id`) gerando pares limpos de Pergunta do Cliente e Resposta do Atendente, ideais para bases de conhecimento e RAG.
- **Sanitização PII**: Mascara automaticamente CPF, E-mail, Telefone e Cartões de Crédito antes da exportação.
- **Histórico Integral (IndexedDB)**: A exportação não se limita às mensagens já visíveis na aba — o conteúdo força o WhatsApp Web a carregar o histórico antigo do IndexedDB (`loadEarlierMsgs`), paginando até o fim real de cada conversa, com retries quando o carregamento falha. Exportas grandes demoram mais (está baixando o histórico de verdade). Ver `TROUBLESHOOTING.md` item 12.
- **Exportação Fragmentada por Conversa**: Cada conversa vira um arquivo próprio (`whatsapp-<chat>-<timestamp>.json|.sqlite`), baixado uma por vez em segundo plano (o loop roda no service worker — pode fechar o popup que a exportação continua). Só uma conversa reside em memória por vez, e as mensagens hidratadas de cada chat são liberadas do store do WhatsApp após a exportação. Contas com histórico de anos não estouram mais a memória (`Código de erro: Out of Memory`). Ver `TROUBLESHOOTING.md` item 13.

---

## 🚀 Instalação e Execução

### 1. Compilar a Extensão
```bash
npm install
npm run build
```

### 2. Carregar no Navegador
1. Abra o Chrome, Brave ou Edge e acesse: `chrome://extensions/`.
2. Ative a opção **Modo do desenvolvedor** no canto superior direito.
3. Clique no botão **Carregar sem compactação** (ou *Load unpacked*).
4. Selecione a pasta `extension/dist`.
5. Abra o WhatsApp Web (`https://web.whatsapp.com`) e efetue login com o QR Code.
6. Clique no ícone da extensão para acessar todos os controles.

> **💡 Dica para Exportação 100% Autônoma em Segundo Plano:**
> Para o Chrome baixar todas as conversas sem abrir caixas de diálogo do Windows a cada chat:
> - Em `chrome://settings/downloads`, desative a opção *"Perguntar onde salvar cada arquivo antes de fazer download"*.
> - Em `chrome://settings/content/automaticDownloads`, selecione *"Os sites podem pedir para fazer o download de vários arquivos automaticamente"*.

---

## 🧪 Testes Automatizados

O projeto inclui suíte completa de testes de ponta a ponta:
```bash
npm test
```
Verifica:
- Sanitização de dados pessoais (PII / LGPD).
- Geração em memória do banco SQLite WASM e execução da View `v_faq_turnos`.
- Testes E2E de integração com clientes externos e WebSockets.
- Checagem estrita de tipos com TypeScript (`npx tsc --noEmit`).
