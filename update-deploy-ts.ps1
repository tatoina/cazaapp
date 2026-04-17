# Script pre-deploy: actualiza timestamps en HTML
# Cada ejecución genera un nuevo timestamp que el cliente detecta automáticamente

$timestamp = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds().ToString()
Write-Host "New timestamp: $timestamp"

# Actualizar index.html
$indexPath = "index.html"
$indexText = [IO.File]::ReadAllText($indexPath)
$indexText = $indexText -replace 'content="\d+"\s+id="deploy-ts"', "content=""$timestamp"" id=""deploy-ts"""
[IO.File]::WriteAllText($indexPath, $indexText)
Write-Host "[OK] index.html updated"

# Actualizar login.html
$loginPath = "login.html"
$loginText = [IO.File]::ReadAllText($loginPath)
$loginText = $loginText -replace 'content="\d+"\s+id="deploy-ts"', "content=""$timestamp"" id=""deploy-ts"""
[IO.File]::WriteAllText($loginPath, $loginText)
Write-Host "[OK] login.html updated"

Write-Host ""
Write-Host "Ready to deploy. Run: firebase deploy --only hosting"
