# O leitor de documentos em produção: contêiner próprio, sem segredo, sem papel da nuvem e sem rota
# para o banco (docs/backend/entregas/BE-E2.md, "O leitor em produção"; a tarefa está em nuvem.yaml).
FROM python:3.13-slim
RUN apt-get update \
  && apt-get install -y --no-install-recommends tesseract-ocr tesseract-ocr-por util-linux \
  && rm -rf /var/lib/apt/lists/*
WORKDIR /leitor
COPY requirements.txt .
RUN sed '/Só dos testes/,$d' requirements.txt > producao.txt && pip install --no-cache-dir -r producao.txt
COPY leitor.py servico.py ./
COPY heild_leitor ./heild_leitor
# O serviço começa como root só para dar a cada leitura um usuário descartável (servico.py). O disco é
# só de leitura, e a única pasta gravável é esta, em que só o root escreve: a leitura fica presa na
# subpasta dela e não deixa nada para a seguinte.
RUN mkdir -m 0711 /trabalho && chmod -R a+rX,go-w /leitor
VOLUME ["/trabalho"]
USER root
ENV HEILD_LEITOR_ENDERECO=0.0.0.0 HEILD_LEITOR_PASTA=/trabalho PYTHONDONTWRITEBYTECODE=1
EXPOSE 8791
CMD ["python3", "-I", "servico.py"]
