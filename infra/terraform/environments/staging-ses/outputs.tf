# Terraform creates these records; the output is for checking them.
output "dns_records" {
  description = "Every DNS record needed for SES verification and authentication"
  # Sensitive because the DMARC record can carry a report address.
  sensitive = true
  value = [
    for record in concat(cloudflare_dns_record.dkim, [
      cloudflare_dns_record.mail_from_mx,
      cloudflare_dns_record.mail_from_spf,
      cloudflare_dns_record.dmarc,
    ]) : { type = record.type, name = record.name, value = record.content, priority = record.priority }
  ]
}

output "aws_region" {
  value = var.aws_region
}

output "from_address" {
  value = local.from_address
}

output "sender_user_name" {
  value = aws_iam_user.newsletter.name
}

output "send_policy_arn" {
  value = aws_iam_policy.send.arn
}

output "configuration_set_name" {
  value = aws_sesv2_configuration_set.main.configuration_set_name
}

output "events_topic_arn" {
  description = "For the newsletter's \"Amazon SES: SNS topic ARN\" setting."
  value       = aws_sns_topic.ses_events.arn
}
