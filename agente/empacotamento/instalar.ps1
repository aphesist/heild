# Instala e vincula o agente no Windows. PowerShell como Administrador, na pasta do pacote:
#   .\instalar.ps1 -Servidor https://api.exemplo.com.br -Codigo XXXX-XXXX -PastaPermitida D:\Contabilidade
param(
  [Parameter(Mandatory = $true)][string]$Servidor,
  [Parameter(Mandatory = $true)][string]$Codigo,
  [Parameter(Mandatory = $true)][string[]]$PastaPermitida,
  # Onde a Heild pode gravar, dentro de cada pasta (padrão: Heild).
  [string[]]$PastaDeGravacao = @(),
  # Para onde os arquivos podem ir além do servidor (normalmente o vínculo já informa).
  [string[]]$HostArquivo = @(),
  # Este computador já tem um vínculo e ele vai ser trocado.
  [switch]$Substituir
)
$ErrorActionPreference = "Stop"
$eu = [Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()
if (-not $eu.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) { throw "Abra o PowerShell como Administrador." }
$programa = Join-Path $PSScriptRoot "agente-heild.exe"
$assinatura = Get-AuthenticodeSignature $programa
# Sem assinatura, avisa (o certificado ainda não existe). Assinatura que não confere é arquivo
# adulterado: não instala.
if ($assinatura.Status -eq "NotSigned") { Write-Warning "O programa não tem assinatura de código." }
elseif ($assinatura.Status -ne "Valid") { throw "A assinatura de código do programa não confere ($($assinatura.Status)): não instale." }
$extra = @()
foreach ($p in $PastaPermitida) { $extra += @("--pasta-permitida", $p) }
foreach ($g in $PastaDeGravacao) { $extra += @("--pasta-de-gravacao", $g) }
foreach ($h in $HostArquivo) { $extra += @("--host-arquivo", $h) }
if ($Substituir) { $extra += "--substituir" }
& $programa vincular --servidor $Servidor --codigo $Codigo @extra
if ($LASTEXITCODE -ne 0) { throw "O vínculo falhou." }
& $programa instalar
if ($LASTEXITCODE -ne 0) { throw "A instalação do serviço falhou." }
