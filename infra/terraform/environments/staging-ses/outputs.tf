output "aws_region" {
  value = var.aws_region
}

output "from_address" {
  value = var.from_address
}

output "ses_access_key_id" {
  value     = aws_iam_access_key.newsletter.id
  sensitive = true
}

output "ses_secret_access_key" {
  value     = aws_iam_access_key.newsletter.secret
  sensitive = true
}
