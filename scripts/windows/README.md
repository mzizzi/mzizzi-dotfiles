# Windows setup

Install Git and Claude Code, then in PowerShell:

```powershell
Set-ExecutionPolicy -Scope CurrentUser RemoteSigned
git clone https://github.com/mzizzi/mzizzi-dotfiles.git $HOME\code\mzizzi-dotfiles
& $HOME\code\mzizzi-dotfiles\scripts\windows\install.ps1
```

If you use both Windows PowerShell and PowerShell 7, run the last command in each: they have separate profiles.

Open a new PowerShell window and check that `claude plugin list` shows `codex@openai-codex` enabled.
