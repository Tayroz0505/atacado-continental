/* Gerador do contrato de locação em PDF, no navegador (sem servidor).
 * Porte do gerar_contrato.py: o modelo (contrato/modelo_contrato.pdf) ganha,
 * depois da última página, o ANEXO I com os dados do cliente, do aparelho e da
 * locação, e as linhas de assinatura. Mesmo layout e mesmas medidas.
 * Depende da biblioteca pdf-lib (window.PDFLib).
 * Uso: const bytes = await ContratoPdf.gerarBytes(ContratoPdf.prepararDados(campos));
 */
(function (global) {
  'use strict';

  const ARQUIVO_MODELO = 'contrato/modelo_contrato.pdf';
  const LEFT = 42.0, RIGHT = 554.2, SIZE = 10.5, PITCH = 17.0, LIMITE = 800.0;
  // logo da página 21 do modelo (medidas do topo da página, como no script Python)
  const LOGO = {x0: 428.5, y0: 7.6, x1: 553.5, y1: 55.2};
  const LOCADORA = 'Atacado Continental - ELIESER CAMARGO CARNEIRO DESENVOLVIMENTO DE SOFTWARE LTDA, CNPJ 63.202.409/0001-00';

  // Campos do anexo: [rótulo impresso, chave, obrigatório]
  const SECOES = [
    ['Dados do cliente', [
      ['Nome completo', 'nome', true],
      ['Data de nascimento', 'nascimento', true],
      ['CPF', 'cpf', true],
      ['Telefone / WhatsApp', 'telefone', true],
      ['E-mail', 'email', true],
      ['Rua', 'rua', true],
      ['Número', 'numero', true],
      ['Complemento', 'complemento', false],
      ['Bairro', 'bairro', true],
      ['Cidade', 'cidade', true],
      ['UF', 'uf', true],
      ['CEP', 'cep', true],
    ]],
    ['Aparelho e locação', [
      ['Modelo do aparelho', 'modelo', true],
      ['Cor', 'cor', true],
      ['Capacidade de armazenamento', 'capacidade', true],
      ['IMEI / número de série', 'imei', true],
      ['Estado de conservação', 'conservacao', true],
      ['Acessórios na caixa', 'acessorios', true],
      ['Valor mensal do aluguel', 'valor_mensal', true],
      ['Dia do vencimento', 'vencimento', true],
    ]],
  ];

  // Campos que só existem no formulário (entram composto em outro campo do anexo)
  const SO_FORMULARIO = [['Saúde da bateria (%)', 'bateria', true]];

  let modeloCache = null;

  async function carregarModelo() {
    if (!modeloCache) {
      const r = await fetch(ARQUIVO_MODELO, {cache: 'no-cache'});
      if (!r.ok) throw new Error('não consegui abrir o modelo do contrato (erro ' + r.status + ')');
      modeloCache = new Uint8Array(await r.arrayBuffer());
    }
    return modeloCache.slice();
  }

  // A fonte padrão do PDF só escreve o conjunto WinAnsi; o resto vira "?"
  function seguro(t) {
    return String(t ?? '')
      .replace(/ /g, ' ')
      .replace(/[^\x20-\x7E\xA0-\xFFŒœŠšŸŽžƒ–—‘’‚“”„†‡•…‰€™]/g, '?');
  }

  // Quebra o texto em linhas que caibam na largura (mesma regra do _wrap do Python)
  function quebrar(t, fonte, tam, largura) {
    const linhas = [];
    let atual = '';
    for (const p of String(t).split(/\s+/).filter(Boolean)) {
      const cand = atual ? atual + ' ' + p : p;
      if (atual && fonte.widthOfTextAtSize(seguro(cand), tam) > largura) {
        linhas.push(atual);
        atual = p;
      } else {
        atual = cand;
      }
    }
    linhas.push(atual);
    return linhas;
  }

  // "150,00" / "R$ 1.150,00" / "150" -> número
  function valorNumero(v) {
    let s = String(v ?? '').replace(/R\$/gi, '').replace(/\s/g, '');
    if (s.includes(',')) s = s.replace(/\./g, '').replace(',', '.');
    const n = Number(s);
    return Number.isFinite(n) ? n : NaN;
  }

  function formatarReais(n) {
    return new Intl.NumberFormat('pt-BR', {style: 'currency', currency: 'BRL'}).format(n);
  }

  // Confere os campos digitados. Devolve a mensagem de erro, ou '' se estiver tudo certo.
  function validar(c) {
    const faltando = [];
    for (const [rotulo, chave, obrig] of [...SECOES.flatMap(s => s[1]), ...SO_FORMULARIO]) {
      if (obrig && !String(c[chave] ?? '').trim()) faltando.push(rotulo);
    }
    if (faltando.length) return 'Preencha: ' + faltando.join(', ') + '.';
    const bat = Number(c.bateria);
    if (!(Number.isInteger(bat) && bat >= 0 && bat <= 100)) return 'Saúde da bateria: use um número inteiro de 0 a 100.';
    const dia = Number(c.vencimento);
    if (!(Number.isInteger(dia) && dia >= 1 && dia <= 31)) return 'Dia do vencimento: use um número de 1 a 31.';
    if (!(valorNumero(c.valor_mensal) > 0)) return 'Valor mensal: use um valor maior que zero, como 150,00.';
    if (!/^[A-Za-z]{2}$/.test(String(c.uf).trim())) return 'UF: use a sigla do estado, com 2 letras.';
    return '';
  }

  // Converte o que foi digitado no formato do anexo (data dd/mm/aaaa, valor em reais, bateria no estado)
  function prepararDados(c) {
    const d = {...c};
    d.nascimento = /^\d{4}-\d{2}-\d{2}$/.test(c.nascimento)
      ? c.nascimento.split('-').reverse().join('/')
      : String(c.nascimento).trim();
    d.uf = String(c.uf).trim().toUpperCase();
    d.valor_mensal = formatarReais(valorNumero(c.valor_mensal));
    d.conservacao = String(c.conservacao).trim() + ', bateria ' + Number(c.bateria) + '%';
    return d;
  }

  // Monta o PDF: modelo + ANEXO I na última página. Devolve os bytes do PDF.
  async function gerarBytes(dados) {
    if (!global.PDFLib) throw new Error('a biblioteca de PDF não carregou; confira a internet e recarregue a página');
    const {PDFDocument, StandardFonts, rgb} = global.PDFLib;
    const doc = await PDFDocument.load(await carregarModelo());
    const paginas = doc.getPages();
    const base = paginas[paginas.length - 1];
    const {width: W, height: H} = base.getSize();
    const anexo = doc.addPage([W, H]);
    const fr = await doc.embedFont(StandardFonts.Helvetica);
    const fb = await doc.embedFont(StandardFonts.HelveticaBold);
    const preto = rgb(0, 0, 0);

    // y aqui é contado de cima para baixo, como no Python; converte para a base da página
    const topo = y => H - y;
    const texto = (t, x, y, fonte, tam = SIZE) =>
      anexo.drawText(seguro(t), {x, y: topo(y), size: tam, font: fonte, color: preto});
    const linha = (x1, y1, x2) =>
      anexo.drawLine({start: {x: x1, y: topo(y1)}, end: {x: x2, y: topo(y1)}, thickness: 0.6, color: preto});
    const checar = y => { if (y > LIMITE) throw new Error('o anexo não cabe em uma página'); };

    const logo = await doc.embedPage(base, {
      left: LOGO.x0, bottom: H - LOGO.y1, right: LOGO.x1, top: H - LOGO.y0,
    });
    anexo.drawPage(logo, {x: LOGO.x0, y: H - LOGO.y1, width: LOGO.x1 - LOGO.x0, height: LOGO.y1 - LOGO.y0});

    let y = 110;
    texto('ANEXO I - DADOS DA LOCAÇÃO E ASSINATURAS', LEFT, y, fb, 12);
    y += 8;
    linha(LEFT, y, RIGHT);
    y += 22;

    for (const [titulo, campos] of SECOES) {
      texto(titulo, LEFT, y, fb, 11);
      y += PITCH + 3;
      for (const [rotulo, chave] of campos) {
        let valor = String(dados[chave] ?? '').trim();
        if (chave === 'vencimento' && /^\d+$/.test(valor)) valor = 'dia ' + valor + ' de cada mês';
        if (!valor) valor = '_'.repeat(30);
        const rot = rotulo + ': ';
        // folga de 3 pt: a largura medida pelo pdf-lib fica um pouco abaixo da que o leitor desenha
        const xVal = LEFT + fb.widthOfTextAtSize(seguro(rot), SIZE) + 3;
        const linhas = quebrar(valor, fr, SIZE, RIGHT - xVal - 3);
        texto(rot, LEFT, y, fb);
        linhas.forEach((ln, i) => {
          texto(ln, xVal, y, fr);
          if (i < linhas.length - 1) y += PITCH;
        });
        y += PITCH;
        checar(y);
      }
      y += 10;
    }

    texto('Assinaturas', LEFT, y, fb, 11);
    y += 42;
    checar(y + 90);

    linha(LEFT, y, LEFT + 300);
    texto('Assinatura do(a) cliente', LEFT, y + 14, fr);
    texto(dados.nome + ' - CPF ' + dados.cpf, LEFT, y + 28, fr);
    y += 70;

    linha(LEFT, y, LEFT + 300);
    texto('Assinatura da locadora', LEFT, y + 14, fr);
    quebrar(LOCADORA, fr, SIZE, RIGHT - LEFT - 6).forEach((ln, i) => texto(ln, LEFT, y + 28 + i * PITCH, fr));
    y += 92;

    texto('São Paulo, ______ de ____________________ de ________.', LEFT, y, fr);
    return await doc.save();
  }

  // Nome do arquivo sem acento e sem espaço: "João Silva" -> "joao_silva"
  function nomeArquivo(nome) {
    return String(nome ?? '')
      .normalize('NFD').replace(/[̀-ͯ]/g, '')
      .replace(/[^A-Za-z0-9]+/g, '_').replace(/^_+|_+$/g, '').toLowerCase() || 'cliente';
  }

  global.ContratoPdf = {SECOES, SO_FORMULARIO, validar, prepararDados, gerarBytes, nomeArquivo};
})(window);
