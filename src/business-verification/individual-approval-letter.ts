const consoleUrl = 'https://www.stackaura.co.za/dashboard/verification/individual';
const heading = 'Your identity is verified.';
const message = 'Your ID and selfie checks passed. You can now submit your business details.';
const action = 'Open Merchant Console';
const signature = 'The StackAura team';

export const individualApprovalLetter = {
  text: [heading, message, action, consoleUrl, signature].join('\n\n'),
  html: `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${heading}</title>
</head>
<body style="margin:0;background-color:#eeeae1;color:#10372d;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background-color:#eeeae1;">
    <tr><td align="center" style="padding:20px 12px;">
      <!--[if mso]><table role="presentation" width="560" cellpadding="0" cellspacing="0"><tr><td><![endif]-->
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background-color:#fffaf0;">
        <tr><td style="padding:32px 28px 0;">
          <div style="padding-bottom:22px;border-bottom:2px solid #174938;font:700 30px/36px Arial,sans-serif;color:#102f26;">StackAura<span style="color:#aed63b;">.</span></div>
          <h1 style="margin:38px 0 18px;font:700 40px/1.1 Georgia,'Times New Roman',serif;color:#10372d;">${heading}</h1>
          <p style="margin:0 0 28px;font:20px/1.5 Georgia,'Times New Roman',serif;color:#21382f;">${message}</p>
          <table role="presentation" cellpadding="0" cellspacing="0"><tr><td bgcolor="#104736" style="border-radius:4px;">
            <a href="${consoleUrl}" style="display:inline-block;border:12px solid #104736;border-left-width:20px;border-right-width:20px;border-radius:4px;background-color:#104736;color:#ffffff;text-decoration:none;font:700 17px/22px Arial,sans-serif;">${action}</a>
          </td></tr></table>
          <p style="margin:30px 0 36px;font:italic 21px/1.4 Georgia,'Times New Roman',serif;color:#163e31;">${signature}</p>
          <p style="margin:0;padding:16px 0 24px;border-top:1px solid #8b9c8d;font:13px/20px Arial,sans-serif;color:#40574a;">StackAura &middot; Merchant Console</p>
        </td></tr>
      </table>
      <!--[if mso]></td></tr></table><![endif]-->
    </td></tr>
  </table>
</body>
</html>`,
};
