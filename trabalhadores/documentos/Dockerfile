# O leitor de documentos em produção: contêiner próprio, sem segredo, sem papel da nuvem e sem rota
# para o banco (docs/backend/entregas/BE-E2.md, "O leitor em produção").
# Rodar com sistema de arquivos só de leitura e /tmp em memória.
FROM python:3.13-slim
RUN apt-get update \
  && apt-get install -y --no-install-recommends tesseract-ocr tesseract-ocr-por \
  && rm -rf /var/lib/apt/lists/*
WORKDIR /leitor
COPY requirements.txt .
RUN sed '/Só dos testes/,$d' requirements.txt > producao.txt && pip install --no-cache-dir -r producao.txt
COPY leitor.py servico.py ./
COPY heild_leitor ./heild_leitor
RUN useradd --system --no-create-home --shell /usr/sbin/nologin leitor
USER leitor
ENV HEILD_LEITOR_ENDERECO=0.0.0.0 PYTHONDONTWRITEBYTECODE=1
EXPOSE 8791
CMD ["python3", "-I", "servico.py"]
